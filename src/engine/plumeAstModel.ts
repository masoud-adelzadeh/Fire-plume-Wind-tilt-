import { getFuelSpec, STEEL_ARCHETYPES } from './presets';
import type {
  DimensionlessCurvePoint,
  EnsembleStatsSeries,
  FireParams,
  FuelTypeId,
  FullSimulationOutput,
  PlumeInstantState,
  ProbeLocation,
  RadialSweepPoint,
  ReductionFitSummary,
  SteelArchetype,
  Tier1Result,
  TierEnsembleResult,
  WindParams,
  WindTimeStep,
} from './types';
import { computeDeckMeanWind, generateSyntheticWindSeries } from './windModel';

export const STEFAN_BOLTZMANN = 5.670374419e-8; // W / (m^2 K^4)
export const STANDARD_HC_FIRE = 25.0; // W / (m^2 K) — constant baseline for Tiers 1-3
export const GRAVITY = 9.81; // m/s^2
export const CP_AIR_KJ = 1.005; // kJ / (kg K)
export const GIRDER_CHAR_LENGTH_M = 0.5; // Characteristic flange/web length for forced convection

/**
 * Tier 4 wind-driven convective heat-transfer coefficient h_c(U) in W / (m^2 K).
 * Combines natural convection baseline (9 W/m^2K in ambient air, 25 W/m^2K in hot plume)
 * with turbulent crossflow forced convection h_forced = 11.4 * U^0.8 / L_char^0.2.
 */
export function computeForcedConvectionHc(windSpeedMs: number, gasTempRiseK: number): number {
  const plumeBlend = Math.min(1, Math.max(0, gasTempRiseK / 300));
  const hNat = 9.0 + 16.0 * plumeBlend;
  const hForced =
    (11.4 * Math.pow(Math.max(0, windSpeedMs), 0.8)) / Math.pow(GIRDER_CHAR_LENGTH_M, 0.2);
  return Math.min(115, Math.max(hNat, hForced));
}

/**
 * Exact closed-form Ferrari solution for Wickström's Adiabatic Surface Temperature (AST):
 *   eps * sigma * T_AST^4 + h_c * T_AST = eps * q_inc + h_c * T_g
 * Written as depressed quartic T^4 + p*T - q = 0 (p > 0, q > 0).
 * Guaranteed unique positive real root with cancellation-free Cardano cubic resolvent.
 */
export function solveAstClosedFormK(
  gasTempK: number,
  incidentFluxWm2: number,
  emissivity = 0.7,
  hc = STANDARD_HC_FIRE
): { astK: number; residualK: number } {
  const epsSigma = Math.max(1e-12, emissivity * STEFAN_BOLTZMANN);
  const p = hc / epsSigma;
  const q = Math.max(1e-6, (emissivity * Math.max(0, incidentFluxWm2) + hc * gasTempK) / epsSigma);

  // Resolvent cubic: y^3 + q*y - p^2 / 8 = 0
  const A = (p * p) / 16;
  const qThird = q / 3;
  const B = Math.sqrt(A * A + qThird * qThird * qThird);

  const u = Math.cbrt(A + B);
  const v = Math.cbrt(Math.max(0, B - A));
  // Cancellation-free formula for u - v = 2A / (u^2 + uv + v^2)
  const denom = u * u + u * v + v * v;
  const y = denom > 0 ? (2 * A) / denom : 0;

  let astK: number;
  if (y <= 1e-18) {
    astK = Math.pow(q, 0.25);
  } else {
    const s = Math.sqrt(2 * y);
    const disc = Math.max(0, (2 * p) / s - 2 * y);
    astK = 0.5 * (-s + Math.sqrt(disc));
  }

  const fVal = Math.pow(astK, 4) + p * astK - q;
  const dfVal = 4 * Math.pow(astK, 3) + p;
  const residualK = Math.abs(fVal / dfVal);

  return { astK, residualK };
}

/**
 * Eurocode 3 (EN 1993-1-2) carbon steel specific heat capacity c_s(T) in J / (kg K).
 */
export function eurocodeSteelCp(tempC: number): number {
  const T = Math.max(20, Math.min(1200, tempC));
  if (T < 600) {
    return 425 + 7.73e-1 * T - 1.69e-3 * T * T + 2.22e-6 * T * T * T;
  }
  if (T < 735) {
    return 666 + 13002 / (738 - T);
  }
  if (T < 900) {
    return 545 + 17820 / (T - 731);
  }
  return 650;
}

/**
 * Instantaneous HRR (MW) with t-squared growth ramp, steady plateau, and linear decay tail.
 */
export function evaluateHrrMW(fire: FireParams, tSec: number): number {
  const durationSec = Math.max(300, fire.durationMin * 60);
  const tGrowth = Math.max(1, fire.growthTimeMin * 60);
  const decayStart = Math.max(tGrowth + 1, durationSec * Math.min(1.0, Math.max(0.5, fire.decayStartFrac)));

  if (tSec <= 0) return fire.hrrMW * 0.02;
  if (tSec < tGrowth) {
    const ratio = tSec / tGrowth;
    return fire.hrrMW * Math.max(0.02, ratio * ratio);
  }
  if (tSec <= decayStart || fire.decayStartFrac >= 0.995) {
    return fire.hrrMW;
  }
  const decaySpan = Math.max(1, durationSec - decayStart);
  const decayProgress = Math.min(1, (tSec - decayStart) / decaySpan);
  // Linear decay down to 4% smoldering tail
  return fire.hrrMW * Math.max(0.04, 1 - 0.96 * decayProgress);
}

export interface PlumeEvalOptions {
  useForcedConvectionCooling?: boolean;
  enableSoffitCeilingJet?: boolean;
  deckClearanceM?: number;
  fuelTypeId?: FuelTypeId;
}

/**
 * Closed-form Heskestad–Thomas wind-tilted fire plume & multi-segment solid-flame radiation evaluator,
 * with optional Alpert deck-soffit ceiling-jet spreading and Tier 4 forced-convection h_c(U).
 */
export function evaluatePlumePoint(
  probe: ProbeLocation,
  hrrMW: number,
  diameterM: number,
  radiativeFraction: number,
  windSpeedMs: number,
  windDirDeg: number,
  ambientTempC: number,
  options: PlumeEvalOptions = {}
): PlumeInstantState {
  const Qkw = Math.max(50, hrrMW * 1000);
  const D = Math.max(0.5, diameterM);
  const TinfK = ambientTempC + 273.15;
  const rhoInf = 353 / TinfK;

  // Heskestad mean flame height L_f and virtual origin z_0
  const Lf = Math.max(0.75 * D, 0.235 * Math.pow(Qkw, 0.4) - 1.02 * D);
  const z0 = 0.083 * Math.pow(Qkw, 0.4) - 1.02 * D;

  // Thomas dimensionless wind velocity u*
  const uChar = Math.pow((GRAVITY * Qkw) / (rhoInf * CP_AIR_KJ * TinfK * D), 1 / 3);
  const uStar = Math.max(0, windSpeedMs) / Math.max(0.2, uChar);

  // Wind-induced flame tilt angle theta from vertical
  const cosTheta = uStar <= 1.0 ? 1.0 : Math.max(0.22, Math.pow(uStar, -0.5));
  const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
  const tiltDeg = (Math.acos(cosTheta) * 180) / Math.PI;

  const dirRad = (windDirDeg * Math.PI) / 180;
  const ex = sinTheta * Math.cos(dirRad);
  const ey = sinTheta * Math.sin(dirRad);
  const ez = cosTheta;

  const px = probe.x;
  const py = probe.y;
  const pz = Math.max(0.2, probe.z);

  // Project target onto tilted plume centerline
  const s = px * ex + py * ey + pz * ez;
  const dx = px - s * ex;
  const dy = py - s * ey;
  const dz = pz - s * ez;
  const rPerp = Math.sqrt(dx * dx + dy * dy + dz * dz);

  // Fuel-specific luminous flame core temperature rise & smoke obscuration for large pool fires
  const fuel = getFuelSpec(options.fuelTypeId ?? 'diesel');
  const sootAtten =
    D > 4 ? 1 - fuel.smokeBlockageFactor * Math.min(1, (D - 4) / 10) : 1;
  const deltaTFlame = fuel.flameCoreDeltaTK * (0.92 + 0.08 * sootAtten);
  const flameTempK = TinfK + deltaTFlame;
  const flameRadius = 0.46 * D;
  const flameEmissivity = (1 - Math.exp(-fuel.kBeta * 0.25 * D)) * sootAtten;
  const blackbodyFlameFlux = flameEmissivity * STEFAN_BOLTZMANN * Math.pow(flameTempK, 4);
  const ambientRadFlux = STEFAN_BOLTZMANN * Math.pow(TinfK, 4);

  // Centerline gas temperature rise along plume axis
  const QcKw = (1 - radiativeFraction) * Qkw;
  let deltaT0 = 0;
  if (s > -0.5 * D) {
    const sPos = Math.max(0.1, s);
    if (sPos <= 0.58 * Lf) {
      deltaT0 = deltaTFlame;
    } else {
      const sEff = Math.max(0.6, sPos - z0);
      const heskestadDeltaT = 25.0 * Math.pow(Math.pow(QcKw, 0.4) / sEff, 5 / 3);
      const entrainmentDilution = 1 / (1 + 0.14 * Math.max(0, uStar - 1));
      deltaT0 = Math.min(deltaTFlame, heskestadDeltaT * entrainmentDilution);
    }
    if (s < 0) {
      deltaT0 *= Math.exp(-Math.pow(s / (0.35 * D), 2));
    }
  }

  // Gaussian radial plume temperature half-width
  const sWidth = Math.max(0, s);
  const bT = 0.52 * D + 0.125 * sWidth * (1 + 0.16 * Math.max(0, uStar - 1));
  const radialFactor = Math.exp(-Math.pow(rPerp / Math.max(0.4, bT), 2));
  let gasTempRiseK = deltaT0 * radialFactor;

  // Optional Alpert Deck Soffit Ceiling-Jet radial spreading beneath the bridge underside
  let ceilingJetRadExtraW = 0;
  if (options.enableSoffitCeilingJet && options.deckClearanceM && options.deckClearanceM > 1.5) {
    const H = options.deckClearanceM;
    // Vertical proximity to the bridge deck soffit (strongest within ~1.4 m below deck)
    if (pz <= H + 0.8 && pz >= H - 3.2) {
      const zDist = Math.abs(H - pz);
      const vertWeight = Math.exp(-Math.pow(zDist / 1.15, 2));
      const tanTheta = sinTheta / Math.max(0.22, cosTheta);
      const xImp = tanTheta * H * Math.cos(dirRad);
      const yImp = tanTheta * H * Math.sin(dirRad);
      const rImp = Math.hypot(px - xImp, py - yImp);
      const rRatio = rImp / H;
      const windDilute = 1 / (1 + 0.12 * Math.max(0, uStar - 1));
      const rawAlpert =
        rRatio <= 0.18
          ? 16.9 * Math.pow(Qkw, 2 / 3) / Math.pow(H, 5 / 3)
          : 5.38 * Math.pow(Qkw / Math.max(0.5, rImp), 2 / 3) / H;
      const cjDeltaT = Math.min(deltaTFlame * 0.92, rawAlpert * windDilute) * vertWeight;
      if (cjDeltaT > gasTempRiseK) {
        gasTempRiseK = cjDeltaT;
      }
      // Hot ceiling-jet soot layer radiation (optically thin soot emissivity ~0.35)
      if (cjDeltaT > 60) {
        const tCjK = TinfK + cjDeltaT;
        ceilingJetRadExtraW = 0.35 * STEFAN_BOLTZMANN * (Math.pow(tCjK, 4) - Math.pow(TinfK, 4));
      }
    }
  }

  const gasTempK = TinfK + gasTempRiseK;

  // Multi-segment tilted solid-flame radiative incident heat flux (W/m^2)
  const numSeg = 6;
  const qRadTotalW = radiativeFraction * Qkw * 1000;
  const segPowerW = qRadTotalW / numSeg;

  let radSumW = 0;
  for (let i = 0; i < numSeg; i++) {
    const frac = (i + 0.5) / numSeg;
    const sSeg = frac * Lf * 0.92;
    const cx = sSeg * ex;
    const cy = sSeg * ey;
    const cz = sSeg * ez;
    const distSq = (px - cx) * (px - cx) + (py - cy) * (py - cy) + (pz - cz) * (pz - cz);
    const effDistSq = Math.max(flameRadius * flameRadius * 0.9, distSq);
    radSumW += segPowerW / (4 * Math.PI * effDistSq);
  }

  // Smooth flame-envelopment blending
  let flameImmersion = 0;
  if (s >= -0.2 * D && s <= Lf * 1.05) {
    const radialImm = Math.exp(-Math.pow(Math.max(0, rPerp - flameRadius * 0.85) / (0.45 * D), 2));
    const axialImm = s <= 0.82 * Lf ? 1 : Math.max(0, 1 - (s - 0.82 * Lf) / (0.25 * Lf));
    flameImmersion = radialImm * axialImm;
  }

  const incidentFluxWm2 =
    ambientRadFlux +
    Math.min(
      blackbodyFlameFlux - ambientRadFlux,
      Math.max(radSumW + ceilingJetRadExtraW, flameImmersion * (blackbodyFlameFlux - ambientRadFlux))
    );

  const hcUsed = options.useForcedConvectionCooling
    ? computeForcedConvectionHc(windSpeedMs, gasTempRiseK)
    : STANDARD_HC_FIRE;

  const { astK, residualK } = solveAstClosedFormK(gasTempK, incidentFluxWm2, 0.7, hcUsed);

  return {
    hrrMW,
    flameHeightM: Lf,
    uStar,
    tiltDeg,
    dirRad,
    gasTempC: gasTempK - 273.15,
    incidentFluxKwM2: incidentFluxWm2 / 1000,
    hcUsedWm2K: hcUsed,
    astC: astK - 273.15,
    astAnalyticalResidualC: residualK,
  };
}

/**
 * Semi-closed-form Tier 1 worst-case AST optimization across ALL directions [0, 360°) and ALL speeds [0, U_max].
 */
export function evaluateTier1WorstCasePoint(
  probe: ProbeLocation,
  hrrMW: number,
  diameterM: number,
  radiativeFraction: number,
  maxWindMs: number,
  ambientTempC: number,
  options: PlumeEvalOptions = {}
): {
  state: PlumeInstantState;
  optimalWindMs: number;
  optimalDirDeg: number;
} {
  const rHoriz = Math.hypot(probe.x, probe.y);
  const optimalDirDeg = rHoriz < 1e-4 ? 0 : ((Math.atan2(probe.y, probe.x) * 180) / Math.PI + 360) % 360;

  const evalAtU = (u: number) =>
    evaluatePlumePoint(probe, hrrMW, diameterM, radiativeFraction, u, optimalDirDeg, ambientTempC, {
      ...options,
      useForcedConvectionCooling: false,
    });

  const uMax = Math.max(0.5, maxWindMs);
  const Qkw = Math.max(50, hrrMW * 1000);
  const TinfK = ambientTempC + 273.15;
  const rhoInf = 353 / TinfK;
  const uChar = Math.pow((GRAVITY * Qkw) / (rhoInf * CP_AIR_KJ * TinfK * Math.max(0.5, diameterM)), 1 / 3);
  const thetaAlign = Math.atan2(rHoriz, Math.max(0.2, probe.z));
  const cosAlign = Math.max(0.22, Math.cos(thetaAlign));
  const uAlign = Math.min(uMax, uChar / (cosAlign * cosAlign));

  const samples = 14;
  let bestU = 0;
  let bestState = evalAtU(0);

  const candidates = [0, uAlign, uMax];
  for (let i = 1; i < samples; i++) {
    candidates.push((uMax * i) / samples);
  }

  for (const u of candidates) {
    const st = evalAtU(u);
    if (st.astC > bestState.astC) {
      bestState = st;
      bestU = u;
    }
  }

  const span = uMax / samples;
  let a = Math.max(0, bestU - span);
  let b = Math.min(uMax, bestU + span);
  const phiG = (Math.sqrt(5) - 1) / 2;

  for (let iter = 0; iter < 12; iter++) {
    const c = b - phiG * (b - a);
    const d = a + phiG * (b - a);
    const fc = evalAtU(c);
    const fd = evalAtU(d);
    if (fc.astC > fd.astC) {
      b = d;
      if (fc.astC > bestState.astC) {
        bestState = fc;
        bestU = c;
      }
    } else {
      a = c;
      if (fd.astC > bestState.astC) {
        bestState = fd;
        bestU = d;
      }
    }
  }

  return {
    state: bestState,
    optimalWindMs: bestU,
    optimalDirDeg,
  };
}

/**
 * Exact numerical 4th-order Runge-Kutta solver for lumped-capacitance Eurocode 3 steel temperature.
 * Supports optional time-varying forced-convection h_c(t) for Tier 4 wind-driven cooling.
 */
export function solveSteelTemperatureRK4(
  astSeriesC: number[],
  timesSec: number[],
  archetype: SteelArchetype,
  initialTempC: number,
  hcSeries?: number[]
): number[] {
  const n = timesSec.length;
  const tempsC = new Array<number>(n);
  tempsC[0] = initialTempC;

  const amv = archetype.sectionFactor;
  const rho = archetype.steelDensity;
  const eps = archetype.emissivity;

  const dTdt = (tSteelC: number, tAstC: number, hcVal: number): number => {
    const tSteelK = tSteelC + 273.15;
    const tAstK = tAstC + 273.15;
    const qNet =
      hcVal * (tAstK - tSteelK) +
      eps * STEFAN_BOLTZMANN * (Math.pow(tAstK, 4) - Math.pow(tSteelK, 4));
    const cp = eurocodeSteelCp(tSteelC);
    return (amv / (rho * cp)) * qNet;
  };

  for (let i = 1; i < n; i++) {
    const dt = Math.max(0.5, timesSec[i] - timesSec[i - 1]);
    const subSteps = Math.max(1, Math.ceil(dt / 4));
    const h = dt / subSteps;
    let y = tempsC[i - 1];
    const ast0 = astSeriesC[i - 1];
    const ast1 = astSeriesC[i];
    const hc0 = hcSeries ? hcSeries[i - 1] : STANDARD_HC_FIRE;
    const hc1 = hcSeries ? hcSeries[i] : STANDARD_HC_FIRE;

    for (let s = 0; s < subSteps; s++) {
      const f0 = s / subSteps;
      const fMid = (s + 0.5) / subSteps;
      const f1 = (s + 1) / subSteps;
      const a0 = ast0 + (ast1 - ast0) * f0;
      const aMid = ast0 + (ast1 - ast0) * fMid;
      const a1 = ast0 + (ast1 - ast0) * f1;
      const h0 = hc0 + (hc1 - hc0) * f0;
      const hMid = hc0 + (hc1 - hc0) * fMid;
      const h1 = hc0 + (hc1 - hc0) * f1;

      const k1 = dTdt(y, a0, h0);
      const k2 = dTdt(y + 0.5 * h * k1, aMid, hMid);
      const k3 = dTdt(y + 0.5 * h * k2, aMid, hMid);
      const k4 = dTdt(y + h * k3, a1, h1);
      y += (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
    }

    tempsC[i] = y;
  }

  return tempsC;
}

/**
 * Semi-closed-form linearized analytical steel temperature solution for Tier 1 plateau heating:
 *   T_s(t) = T_inf + (T_AST - T_inf) * (1 - exp(-t_eff / tau_s))
 */
export function solveSteelSemiClosedForm(
  peakAstC: number,
  timesSec: number[],
  growthTimeSec: number,
  archetype: SteelArchetype,
  initialTempC: number
): { seriesC: number[]; tauSec: number; hEff: number; radiationNumberNr: number } {
  const tInfK = initialTempC + 273.15;
  const tAstK = Math.max(tInfK + 1, peakAstC + 273.15);
  const tMidK = 0.5 * (tInfK + tAstK);

  const hRadEff = archetype.emissivity * STEFAN_BOLTZMANN * 4 * Math.pow(tMidK, 3);
  const hEff = STANDARD_HC_FIRE + hRadEff;
  const cpEff = 560;
  const tauSec = (archetype.steelDensity * cpEff) / (hEff * archetype.sectionFactor);
  const radiationNumberNr = (archetype.emissivity * STEFAN_BOLTZMANN * Math.pow(tMidK, 3)) / STANDARD_HC_FIRE;

  const tShift = 0.55 * growthTimeSec;
  const seriesC = timesSec.map((t) => {
    const tEff = Math.max(0, t - tShift);
    return initialTempC + (peakAstC - initialTempC) * (1 - Math.exp(-tEff / tauSec));
  });

  return { seriesC, tauSec, hEff, radiationNumberNr };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function summarizeEnsemble(runs: number[][]): EnsembleStatsSeries {
  const nRuns = runs.length;
  const nSteps = runs[0]?.length ?? 0;

  const mean = new Array<number>(nSteps);
  const p50 = new Array<number>(nSteps);
  const p90 = new Array<number>(nSteps);
  const p95 = new Array<number>(nSteps);
  const max = new Array<number>(nSteps);
  const min = new Array<number>(nSteps);

  const col = new Array<number>(nRuns);
  for (let t = 0; t < nSteps; t++) {
    let sum = 0;
    for (let r = 0; r < nRuns; r++) {
      const val = runs[r][t];
      col[r] = val;
      sum += val;
    }
    col.sort((a, b) => a - b);
    mean[t] = sum / nRuns;
    p50[t] = quantile(col, 0.5);
    p90[t] = quantile(col, 0.9);
    p95[t] = quantile(col, 0.95);
    max[t] = col[nRuns - 1];
    min[t] = col[0];
  }

  return {
    mean,
    p50,
    p90,
    p95,
    max,
    min,
    sampleRealization: runs[0] ?? [],
  };
}

function runEnsembleTier(
  tier: 'tier2' | 'tier3' | 'tier4',
  windParams: WindParams,
  fireParams: FireParams,
  probe: ProbeLocation,
  timesSec: number[],
  ensembleCount: number,
  baseSeed: number
): TierEnsembleResult {
  const fixedDir = tier === 'tier2';
  const useForcedCooling = tier === 'tier4';
  // Tier 4 reuses Tier 3's exact wind seeds so T3 vs. T4 isolates convective cooling cleanly
  const seedOffset = fixedDir ? 10007 : 50021;

  const plumeOpts: PlumeEvalOptions = {
    useForcedConvectionCooling: useForcedCooling,
    enableSoffitCeilingJet:
      fireParams.firePosition === 'under-deck' && fireParams.enableSoffitCeilingJet,
    deckClearanceM: fireParams.deckClearanceM,
    fuelTypeId: fireParams.fuelTypeId,
  };

  const astRuns: number[][] = [];
  const steelRunsByArch: Record<string, number[][]> = {};
  for (const arch of STEEL_ARCHETYPES) {
    steelRunsByArch[arch.id] = [];
  }

  let sampleWind: WindTimeStep[] = [];
  let samplePlume: PlumeInstantState[] = [];
  let totalHcSum = 0;
  let totalHcCount = 0;

  for (let r = 0; r < ensembleCount; r++) {
    const runSeed = baseSeed + seedOffset + r * 997;
    const windSeries = generateSyntheticWindSeries(windParams, timesSec, fixedDir, runSeed);
    const astRun = new Array<number>(timesSec.length);
    const hcRun = new Array<number>(timesSec.length);
    const plumeRun = r === 0 ? new Array<PlumeInstantState>(timesSec.length) : null;

    const relProbe: ProbeLocation = {
      x: probe.x,
      y: probe.y - fireParams.fireOffsetYM,
      z: probe.z,
    };

    for (let i = 0; i < timesSec.length; i++) {
      const hrr = evaluateHrrMW(fireParams, timesSec[i]);
      const st = evaluatePlumePoint(
        relProbe,
        hrr,
        fireParams.diameterM,
        fireParams.radiativeFraction,
        windSeries[i].speedMs,
        windSeries[i].dirDeg,
        windParams.ambientTempC,
        plumeOpts
      );
      astRun[i] = st.astC;
      hcRun[i] = st.hcUsedWm2K;
      totalHcSum += st.hcUsedWm2K;
      totalHcCount += 1;
      if (plumeRun) plumeRun[i] = st;
    }

    if (r === 0) {
      sampleWind = windSeries;
      samplePlume = plumeRun ?? [];
    }

    astRuns.push(astRun);

    for (const arch of STEEL_ARCHETYPES) {
      steelRunsByArch[arch.id].push(
        solveSteelTemperatureRK4(
          astRun,
          timesSec,
          arch,
          windParams.ambientTempC,
          useForcedCooling ? hcRun : undefined
        )
      );
    }
  }

  const astStats = summarizeEnsemble(astRuns);
  const runPeakAsts = astRuns.map((run) => Math.max(...run)).sort((a, b) => a - b);
  const meanRunAsts = astRuns.map((run) => run.reduce((acc, v) => acc + v, 0) / run.length);

  const steelStatsByArchetype: Record<string, EnsembleStatsSeries> = {};
  const peakSteelP50ByArchetype: Record<string, number> = {};
  const peakSteelP95ByArchetype: Record<string, number> = {};
  const peakSteelMaxByArchetype: Record<string, number> = {};
  const finalSteelP50ByArchetype: Record<string, number> = {};

  for (const arch of STEEL_ARCHETYPES) {
    const runs = steelRunsByArch[arch.id];
    steelStatsByArchetype[arch.id] = summarizeEnsemble(runs);
    const peaks = runs.map((run) => Math.max(...run)).sort((a, b) => a - b);
    const finals = runs.map((run) => run[run.length - 1] ?? windParams.ambientTempC).sort((a, b) => a - b);
    peakSteelP50ByArchetype[arch.id] = quantile(peaks, 0.5);
    peakSteelP95ByArchetype[arch.id] = quantile(peaks, 0.95);
    peakSteelMaxByArchetype[arch.id] = peaks[peaks.length - 1];
    finalSteelP50ByArchetype[arch.id] = quantile(finals, 0.5);
  }

  return {
    tier,
    astStats,
    peakAstMeanC: runPeakAsts.reduce((a, b) => a + b, 0) / runPeakAsts.length,
    peakAstP50C: quantile(runPeakAsts, 0.5),
    peakAstP95C: quantile(runPeakAsts, 0.95),
    peakAstMaxC: runPeakAsts[runPeakAsts.length - 1],
    timeAveragedAstMeanC: meanRunAsts.reduce((a, b) => a + b, 0) / meanRunAsts.length,
    meanHcWm2K: totalHcCount > 0 ? totalHcSum / totalHcCount : STANDARD_HC_FIRE,
    steelStatsByArchetype,
    peakSteelP50ByArchetype,
    peakSteelP95ByArchetype,
    peakSteelMaxByArchetype,
    finalSteelP50ByArchetype,
    sampleWind,
    samplePlume,
  };
}

/**
 * Runs the complete 4-tier simulation (Tier 1 worst-case envelope, Tier 2 fixed-dir varying-speed,
 * Tier 3 varying speed & direction, Tier 4 Tier 3 + wind-driven forced convective cooling),
 * radial envelope sweep, semi-closed-form verification, and dimensionless master curves.
 */
export function runFullSimulation(
  windParams: WindParams,
  fireParams: FireParams,
  probe: ProbeLocation,
  ensembleCount: number,
  seed: number
): FullSimulationOutput {
  const durationSec = Math.max(300, fireParams.durationMin * 60);
  const numSteps = 91;
  const dt = durationSec / (numSteps - 1);
  const timesSec = Array.from({ length: numSteps }, (_, i) => i * dt);

  const deckMeanWindMs = computeDeckMeanWind(windParams);
  const soffitOpts: PlumeEvalOptions = {
    enableSoffitCeilingJet:
      fireParams.firePosition === 'under-deck' && fireParams.enableSoffitCeilingJet,
    deckClearanceM: fireParams.deckClearanceM,
    fuelTypeId: fireParams.fuelTypeId,
  };

  const relProbe: ProbeLocation = {
    x: probe.x,
    y: probe.y - fireParams.fireOffsetYM,
    z: probe.z,
  };

  // --- TIER 1: Worst-Case Steady Wind Across All Directions & All Speeds ---
  const t1PeakEval = evaluateTier1WorstCasePoint(
    relProbe,
    fireParams.hrrMW,
    fireParams.diameterM,
    fireParams.radiativeFraction,
    windParams.maxEnvelopeWind,
    windParams.ambientTempC,
    soffitOpts
  );

  const tier1AstSeries = timesSec.map((t) => {
    const hrr = evaluateHrrMW(fireParams, t);
    return evaluatePlumePoint(
      relProbe,
      hrr,
      fireParams.diameterM,
      fireParams.radiativeFraction,
      t1PeakEval.optimalWindMs,
      t1PeakEval.optimalDirDeg,
      windParams.ambientTempC,
      soffitOpts
    ).astC;
  });

  const tier1SteelByArch: Record<string, number[]> = {};
  const tier1SemiClosedByArch: Record<string, number[]> = {};
  const tier1PeakSteelByArch: Record<string, number> = {};
  const tier1SemiClosedPeakByArch: Record<string, number> = {};
  const tauSecByArch: Record<string, number> = {};
  const nrByArch: Record<string, number> = {};

  for (const arch of STEEL_ARCHETYPES) {
    const rk4 = solveSteelTemperatureRK4(tier1AstSeries, timesSec, arch, windParams.ambientTempC);
    const semi = solveSteelSemiClosedForm(
      t1PeakEval.state.astC,
      timesSec,
      fireParams.growthTimeMin * 60,
      arch,
      windParams.ambientTempC
    );
    tier1SteelByArch[arch.id] = rk4;
    tier1SemiClosedByArch[arch.id] = semi.seriesC;
    tier1PeakSteelByArch[arch.id] = Math.max(...rk4);
    tier1SemiClosedPeakByArch[arch.id] = Math.max(...semi.seriesC);
    tauSecByArch[arch.id] = semi.tauSec;
    nrByArch[arch.id] = semi.radiationNumberNr;
  }

  const tier1: Tier1Result = {
    peakAstC: t1PeakEval.state.astC,
    optimalWindMs: t1PeakEval.optimalWindMs,
    optimalDirDeg: t1PeakEval.optimalDirDeg,
    optimalTiltDeg: t1PeakEval.state.tiltDeg,
    gasTempC: t1PeakEval.state.gasTempC,
    incidentFluxKwM2: t1PeakEval.state.incidentFluxKwM2,
    astSeriesC: tier1AstSeries,
    steelSeriesByArchetype: tier1SteelByArch,
    semiClosedSteelByArchetype: tier1SemiClosedByArch,
    peakSteelByArchetype: tier1PeakSteelByArch,
    semiClosedPeakByArchetype: tier1SemiClosedPeakByArch,
  };

  // --- TIER 2, TIER 3 & TIER 4 Monte Carlo Ensembles ---
  const safeRuns = Math.max(8, Math.min(80, ensembleCount));
  const tier2 = runEnsembleTier('tier2', windParams, fireParams, probe, timesSec, safeRuns, seed);
  const tier3 = runEnsembleTier('tier3', windParams, fireParams, probe, timesSec, safeRuns, seed);
  const tier4 = runEnsembleTier('tier4', windParams, fireParams, probe, timesSec, safeRuns, seed);

  // --- Radial Sweep along prevailing wind direction at probe elevation z ---
  const sweepRadii = [0, 2, 4, 6, 8, 10, 12, 15, 18, 22];
  const sweepRuns = Math.min(16, safeRuns);
  const sweepTimes = Array.from({ length: 46 }, (_, i) => (i * durationSec) / 45);
  const dirRadPrev = (windParams.prevailingDirDeg * Math.PI) / 180;

  const t2SweepWinds = Array.from({ length: sweepRuns }, (_, r) =>
    generateSyntheticWindSeries(windParams, sweepTimes, true, seed + 70001 + r * 313)
  );
  const t3SweepWinds = Array.from({ length: sweepRuns }, (_, r) =>
    generateSyntheticWindSeries(windParams, sweepTimes, false, seed + 80009 + r * 313)
  );

  const radialSweep: RadialSweepPoint[] = sweepRadii.map((rad) => {
    const pt: ProbeLocation = {
      x: rad * Math.cos(dirRadPrev),
      y: rad * Math.sin(dirRadPrev),
      z: probe.z,
    };

    const t1Pt = evaluateTier1WorstCasePoint(
      pt,
      fireParams.hrrMW,
      fireParams.diameterM,
      fireParams.radiativeFraction,
      windParams.maxEnvelopeWind,
      windParams.ambientTempC,
      soffitOpts
    );
    const t1Series = sweepTimes.map((t) =>
      evaluatePlumePoint(
        pt,
        evaluateHrrMW(fireParams, t),
        fireParams.diameterM,
        fireParams.radiativeFraction,
        t1Pt.optimalWindMs,
        t1Pt.optimalDirDeg,
        windParams.ambientTempC,
        soffitOpts
      ).astC
    );

    const t1SteelC: Record<string, number> = {};
    for (const arch of STEEL_ARCHETYPES) {
      t1SteelC[arch.id] = Math.max(
        ...solveSteelTemperatureRK4(t1Series, sweepTimes, arch, windParams.ambientTempC)
      );
    }

    const evalSweepTier = (winds: WindTimeStep[][], useForcedCooling: boolean) => {
      const astPeaks: number[] = [];
      const steelPeaks: Record<string, number[]> = {};
      for (const arch of STEEL_ARCHETYPES) steelPeaks[arch.id] = [];

      for (let r = 0; r < winds.length; r++) {
        const w = winds[r];
        const astRun = new Array<number>(sweepTimes.length);
        const hcRun = new Array<number>(sweepTimes.length);
        for (let i = 0; i < sweepTimes.length; i++) {
          const st = evaluatePlumePoint(
            pt,
            evaluateHrrMW(fireParams, sweepTimes[i]),
            fireParams.diameterM,
            fireParams.radiativeFraction,
            w[i].speedMs,
            w[i].dirDeg,
            windParams.ambientTempC,
            { ...soffitOpts, useForcedConvectionCooling: useForcedCooling }
          );
          astRun[i] = st.astC;
          hcRun[i] = st.hcUsedWm2K;
        }
        astPeaks.push(Math.max(...astRun));
        for (const arch of STEEL_ARCHETYPES) {
          steelPeaks[arch.id].push(
            Math.max(
              ...solveSteelTemperatureRK4(
                astRun,
                sweepTimes,
                arch,
                windParams.ambientTempC,
                useForcedCooling ? hcRun : undefined
              )
            )
          );
        }
      }
      astPeaks.sort((a, b) => a - b);
      const steelP95: Record<string, number> = {};
      for (const arch of STEEL_ARCHETYPES) {
        steelPeaks[arch.id].sort((a, b) => a - b);
        steelP95[arch.id] = quantile(steelPeaks[arch.id], 0.95);
      }
      return {
        astP50: quantile(astPeaks, 0.5),
        astP95: quantile(astPeaks, 0.95),
        steelP95,
      };
    };

    const t2S = evalSweepTier(t2SweepWinds, false);
    const t3S = evalSweepTier(t3SweepWinds, false);
    const t4S = evalSweepTier(t3SweepWinds, true);

    return {
      radiusM: rad,
      tier1AstC: t1Pt.state.astC,
      tier2AstP95C: t2S.astP95,
      tier3AstP95C: t3S.astP95,
      tier4AstP95C: t4S.astP95,
      tier3AstP50C: t3S.astP50,
      tier1SteelC: t1SteelC,
      tier2SteelP95C: t2S.steelP95,
      tier3SteelP95C: t3S.steelP95,
      tier4SteelP95C: t4S.steelP95,
    };
  });

  // --- Conservatism Reduction Factors, Dimensionless Master Curves & Semi-Closed Accuracy ---
  const plateauEndIdx = Math.max(
    1,
    Math.floor((numSteps - 1) * Math.min(1, fireParams.decayStartFrac))
  );
  const tInf = windParams.ambientTempC;
  const dTAstMax = Math.max(1, tier1.peakAstC - tInf);

  const reductionFits: ReductionFitSummary[] = STEEL_ARCHETYPES.map((arch) => {
    const dT1 = Math.max(1, tier1.peakSteelByArchetype[arch.id] - tInf);
    const dT2P95 = Math.max(0, tier2.peakSteelP95ByArchetype[arch.id] - tInf);
    const dT3P95 = Math.max(0, tier3.peakSteelP95ByArchetype[arch.id] - tInf);
    const dT4P95 = Math.max(0, tier4.peakSteelP95ByArchetype[arch.id] - tInf);
    const dT3P50 = Math.max(0, tier3.peakSteelP50ByArchetype[arch.id] - tInf);

    const rk4Arr = tier1.steelSeriesByArchetype[arch.id];
    const semiArr = tier1.semiClosedSteelByArchetype[arch.id];
    let sqErr = 0;
    let maxErr = 0;
    // Compare semi-closed plateau solution up to decay onset
    for (let i = 0; i <= plateauEndIdx; i++) {
      const err = Math.abs(rk4Arr[i] - semiArr[i]);
      sqErr += err * err;
      if (err > maxErr) maxErr = err;
    }
    const rmse = Math.sqrt(sqErr / Math.max(1, plateauEndIdx + 1));

    const tauSec = Math.max(1, tauSecByArch[arch.id]);
    const t3Series = tier3.steelStatsByArchetype[arch.id]?.p95 ?? [];
    const t4Series = tier4.steelStatsByArchetype[arch.id]?.p95 ?? [];

    const dimensionlessCurve: DimensionlessCurvePoint[] = [];
    for (let i = 0; i <= plateauEndIdx; i += 2) {
      dimensionlessCurve.push({
        tau: timesSec[i] / tauSec,
        thetaTier1: Math.max(0, (rk4Arr[i] - tInf) / dTAstMax),
        thetaTier3P95: Math.max(0, ((t3Series[i] ?? tInf) - tInf) / dTAstMax),
        thetaTier4P95: Math.max(0, ((t4Series[i] ?? tInf) - tInf) / dTAstMax),
      });
    }

    return {
      archetypeId: arch.id,
      tier2P95Ratio: dT2P95 / dT1,
      tier3P95Ratio: dT3P95 / dT1,
      tier4P95Ratio: dT4P95 / dT1,
      tier4CoolingDeltaC:
        tier3.peakSteelP95ByArchetype[arch.id] - tier4.peakSteelP95ByArchetype[arch.id],
      tier3P50Ratio: dT3P50 / dT1,
      semiClosedRmseC: rmse,
      semiClosedMaxErrC: maxErr,
      tauThermalMin: tauSec / 60,
      piFire: durationSec / tauSec,
      piWind: windParams.meanderTimeScaleSec / tauSec,
      radiationNumberNr: nrByArch[arch.id],
      dimensionlessCurve,
    };
  });

  return {
    timesSec,
    deckMeanWindMs,
    tier1,
    tier2,
    tier3,
    tier4,
    radialSweep,
    reductionFits,
    ensembleCount: safeRuns,
    seed,
    computedAtMs: Date.now(),
  };
}
