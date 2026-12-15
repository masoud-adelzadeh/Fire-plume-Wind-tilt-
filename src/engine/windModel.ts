import type { WindParams, WindTimeStep } from './types';

/**
 * Deterministic PRNG (Mulberry32) so Monte Carlo ensembles are reproducible per seed.
 */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianRandom(rng: () => number): number {
  const u1 = Math.max(1e-10, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/**
 * Atmospheric boundary-layer log-law scaling from 10 m reference height to bridge deck height.
 * U(z) = U_10 * ln(z / z0) / ln(10 / z0)
 */
export function computeDeckMeanWind(params: Pick<WindParams, 'meanWind10m' | 'deckHeightM' | 'roughnessZ0'>): number {
  const z0 = Math.min(2.0, Math.max(0.002, params.roughnessZ0));
  const zEff = Math.max(z0 * 2.5, params.deckHeightM);
  const denom = Math.log(10 / z0);
  if (denom <= 0.1) return Math.max(0, params.meanWind10m);
  const factor = Math.log(zEff / z0) / denom;
  return Math.max(0, params.meanWind10m * Math.max(0.35, Math.min(2.5, factor)));
}

/**
 * Longitudinal integral turbulence length scale L_u (m) per ESDU / Eurocode 1 approximation.
 */
function integralLengthScale(zM: number, z0: number): number {
  const zClamped = Math.max(5, Math.min(200, zM));
  const alpha = 0.67 + 0.05 * Math.log(Math.max(0.005, z0));
  return Math.max(30, Math.min(250, 300 * Math.pow(zClamped / 200, alpha)));
}

/**
 * Synthesizes a single wind time series using:
 * 1) Log-law vertical profile at bridge deck elevation
 * 2) Kaimal spectral turbulence via Shinozuka harmonic superposition (24 log-spaced modes)
 * 3) Ornstein-Uhlenbeck directional meander (Tier 3) or fixed direction (Tier 2)
 */
export function generateSyntheticWindSeries(
  params: WindParams,
  timesSec: number[],
  fixedDirection: boolean,
  seed: number
): WindTimeStep[] {
  const rng = createRng(seed);
  const uMean = computeDeckMeanWind(params);
  const sigmaU = uMean * Math.max(0.02, Math.min(0.45, params.turbulenceIntensity));
  const Lu = integralLengthScale(params.deckHeightM, params.roughnessZ0);

  // Build 24 log-spaced frequency bands from 0.0008 Hz to 0.2 Hz
  const numModes = 24;
  const fMin = 0.0008;
  const fMax = 0.2;
  const logStep = Math.log(fMax / fMin) / numModes;

  const freqs: number[] = [];
  const rawWeights: number[] = [];
  const phases: number[] = [];

  let weightSum = 0;
  const uForSpectrum = Math.max(0.5, uMean);

  for (let k = 0; k < numModes; k++) {
    const fLow = fMin * Math.exp(k * logStep);
    const fHigh = fMin * Math.exp((k + 1) * logStep);
    const fMid = Math.sqrt(fLow * fHigh);
    const df = fHigh - fLow;

    // Kaimal spectral density: f * S_u(f) / sigma_u^2 = 4n / (1 + 6n)^(5/3)
    const n = (fMid * Lu) / uForSpectrum;
    const sNorm = (4 * n) / (fMid * Math.pow(1 + 6 * n, 5 / 3));
    const energy = sNorm * df;

    freqs.push(fMid);
    rawWeights.push(energy);
    phases.push(rng() * 2 * Math.PI);
    weightSum += energy;
  }

  // Normalize modal amplitudes so total variance equals sigmaU^2
  const amplitudes = rawWeights.map((w) =>
    weightSum > 0 ? Math.sqrt((2 * sigmaU * sigmaU * w) / weightSum) : 0
  );

  // Slight realization-to-realization mean wind offset (mesoscale variability ±12%)
  const mesoScaleFactor = Math.max(0.6, 1 + 0.12 * gaussianRandom(rng));
  const uRunMean = uMean * mesoScaleFactor;

  // Ornstein-Uhlenbeck directional meander state
  const tauM = Math.max(30, params.meanderTimeScaleSec);
  const sigmaPhi = fixedDirection ? 0 : Math.max(0, params.dirMeanderStdDeg);
  let deltaPhi = fixedDirection ? 0 : sigmaPhi * 0.75 * gaussianRandom(rng);

  const result: WindTimeStep[] = new Array(timesSec.length);
  for (let i = 0; i < timesSec.length; i++) {
    const t = timesSec[i];
    const dt = i > 0 ? Math.max(1, t - timesSec[i - 1]) : 0;

    let uFluct = 0;
    for (let k = 0; k < numModes; k++) {
      uFluct += amplitudes[k] * Math.cos(2 * Math.PI * freqs[k] * t + phases[k]);
    }

    const speedMs = Math.max(0, uRunMean + uFluct);

    if (!fixedDirection && i > 0 && sigmaPhi > 0) {
      const decay = Math.exp(-dt / tauM);
      const innovStd = sigmaPhi * Math.sqrt(Math.max(0, 1 - decay * decay));
      deltaPhi = deltaPhi * decay + innovStd * gaussianRandom(rng);
      // Soft clamp to +/- 3 sigma to avoid unphysical jumps
      deltaPhi = Math.max(-3 * sigmaPhi, Math.min(3 * sigmaPhi, deltaPhi));
    }

    const dirDeg = ((params.prevailingDirDeg + deltaPhi) % 360 + 360) % 360;
    const gustFactor = uMean > 0.1 ? speedMs / uMean : 1;

    result[i] = {
      tSec: t,
      speedMs,
      dirDeg,
      gustFactor,
    };
  }

  return result;
}

export interface HistoricalWindSummary {
  meanWind10m: number;
  turbulenceIntensity: number;
  prevailingDirDeg: number;
  dirMeanderStdDeg: number;
  ambientTempC: number;
  sampleHours: number;
  dateRangeLabel: string;
}

/**
 * Fetches recent 90-day hourly reanalysis wind statistics for any coordinates using Open-Meteo Archive API.
 * Converts meteorological "from" direction to plume-blowing "toward" azimuth (0° = +X East, 90° = +Y North).
 */
export async function fetchLocationWindClimatology(
  latitude: number,
  longitude: number
): Promise<HistoricalWindSummary> {
  const endDate = new Date();
  endDate.setDate(endDate.getDate() - 5);
  const startDate = new Date(endDate);
  startDate.setDate(startDate.getDate() - 90);

  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const startStr = fmt(startDate);
  const endStr = fmt(endDate);

  const url =
    `https://archive-api.open-meteo.com/v1/archive?latitude=${latitude.toFixed(4)}` +
    `&longitude=${longitude.toFixed(4)}&start_date=${startStr}&end_date=${endStr}` +
    `&hourly=wind_speed_10m,wind_direction_10m,temperature_2m&wind_speed_unit=ms`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Climatology request failed (HTTP ${response.status}).`);
  }

  const data = (await response.json()) as {
    hourly?: {
      wind_speed_10m?: Array<number | null>;
      wind_direction_10m?: Array<number | null>;
      temperature_2m?: Array<number | null>;
    };
  };

  const speeds = (data.hourly?.wind_speed_10m ?? []).filter((v): v is number => typeof v === 'number');
  const dirs = (data.hourly?.wind_direction_10m ?? []).filter((v): v is number => typeof v === 'number');
  const temps = (data.hourly?.temperature_2m ?? []).filter((v): v is number => typeof v === 'number');

  if (speeds.length < 24) {
    throw new Error('Insufficient historical records returned for these coordinates.');
  }

  const meanWind10m = speeds.reduce((acc, v) => acc + v, 0) / speeds.length;
  const variance = speeds.reduce((acc, v) => acc + (v - meanWind10m) ** 2, 0) / speeds.length;
  const stdSpeed = Math.sqrt(variance);

  // Convert meteorological direction (degrees clockwise from North, wind FROM)
  // to Cartesian azimuth (degrees CCW from +X East, wind blowing TOWARD)
  let sumCos = 0;
  let sumSin = 0;
  for (let i = 0; i < dirs.length; i++) {
    const metTowardDeg = (dirs[i] + 180) % 360;
    const cartRad = ((90 - metTowardDeg) * Math.PI) / 180;
    sumCos += Math.cos(cartRad);
    sumSin += Math.sin(cartRad);
  }
  const n = Math.max(1, dirs.length);
  const meanCos = sumCos / n;
  const meanSin = sumSin / n;
  const rVec = Math.min(0.999, Math.sqrt(meanCos * meanCos + meanSin * meanSin));
  const prevailingDirDeg = ((Math.atan2(meanSin, meanCos) * 180) / Math.PI + 360) % 360;

  // Circular standard deviation scaled to short-duration fire meander
  const circStdDeg = (Math.sqrt(Math.max(0, -2 * Math.log(Math.max(0.05, rVec)))) * 180) / Math.PI;
  const dirMeanderStdDeg = Math.round(Math.max(12, Math.min(55, circStdDeg * 0.48)));

  // Scale hourly variability into realistic micro-scale turbulence intensity (0.10 - 0.30)
  const turbulenceIntensity = Number(
    Math.max(0.1, Math.min(0.3, (stdSpeed / Math.max(1, meanWind10m)) * 0.32)).toFixed(2)
  );

  const ambientTempC =
    temps.length > 0 ? Math.round(temps.reduce((acc, v) => acc + v, 0) / temps.length) : 10;

  return {
    meanWind10m: Number(meanWind10m.toFixed(1)),
    turbulenceIntensity,
    prevailingDirDeg: Math.round(prevailingDirDeg),
    dirMeanderStdDeg,
    ambientTempC,
    sampleHours: speeds.length,
    dateRangeLabel: `${startStr} to ${endStr}`,
  };
}
