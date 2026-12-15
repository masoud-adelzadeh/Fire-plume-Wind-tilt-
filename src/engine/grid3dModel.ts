import {
  computeForcedConvectionHc,
  CP_AIR_KJ,
  evaluateHrrMW,
  evaluatePlumePoint,
  evaluateTier1WorstCasePoint,
  GRAVITY,
  solveAstClosedFormK,
  STANDARD_HC_FIRE,
  STEFAN_BOLTZMANN,
  type PlumeEvalOptions,
} from './plumeAstModel';
import { getFuelSpec } from './presets';
import type { FireParams, TierMode, WindParams, WindTimeStep } from './types';
import { computeDeckMeanWind, generateSyntheticWindSeries } from './windModel';

export type GridStatMode = 'live' | 'mean' | 'mean1s' | 'mean2s' | 'p95';

export interface AstContourSpec {
  id: string;
  label: string;
  thresholdC: number;
  colorHex: string;
  opacity: number;
  renderOrder: number;
  defaultVisible: boolean;
}

/**
 * Calibrated engineering AST iso-surface thresholds (from inner flame core outward to 100 °C).
 * Render order runs inner -> outer so translucent shells layer cleanly with depthWrite: false.
 */
export const AST_CONTOUR_LEVELS: AstContourSpec[] = [
  {
    id: 'ast-1000',
    label: '1000 °C',
    thresholdC: 1000,
    colorHex: '#FEF08A',
    opacity: 0.78,
    renderOrder: 10,
    defaultVisible: true,
  },
  {
    id: 'ast-800',
    label: '800 °C',
    thresholdC: 800,
    colorHex: '#DC2626',
    opacity: 0.44,
    renderOrder: 11,
    defaultVisible: true,
  },
  {
    id: 'ast-600',
    label: '600 °C',
    thresholdC: 600,
    colorHex: '#EA580C',
    opacity: 0.3,
    renderOrder: 12,
    defaultVisible: true,
  },
  {
    id: 'ast-400',
    label: '400 °C',
    thresholdC: 400,
    colorHex: '#F59E0B',
    opacity: 0.21,
    renderOrder: 13,
    defaultVisible: true,
  },
  {
    id: 'ast-200',
    label: '200 °C',
    thresholdC: 200,
    colorHex: '#0284C7',
    opacity: 0.14,
    renderOrder: 14,
    defaultVisible: true,
  },
  {
    id: 'ast-100',
    label: '100 °C',
    thresholdC: 100,
    colorHex: '#64748B',
    opacity: 0.09,
    renderOrder: 15,
    defaultVisible: false,
  },
];

export interface AstGrid3D {
  nx: number;
  ny: number;
  nz: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
  values: Float32Array; // Indexed as (iz * ny + iy) * nx + ix
  flameHeightM: number;
  tiltDeg: number;
  windDirDeg: number;
  windSpeedMs: number;
}

export interface AstStatGrid3DBundle {
  nx: number;
  ny: number;
  nz: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
  sampleCount: number;
  mean: Float32Array;
  std: Float32Array;
  meanPlus1Sigma: Float32Array;
  meanPlus2Sigma: Float32Array;
  p95: Float32Array;
  tier1Cap: Float32Array;
  flameHeightM: number;
  meanTiltDeg: number;
  deckMeanWindMs: number;
  prevailingDirDeg: number;
  capped2SigmaNodes: number;
}

export interface Grid3DMetrics {
  maxAstC: number;
  deckSoffitPeakAstC: number;
  volumesM3: Record<string, number>;
  maxReach600M: number;
  maxReach200M: number;
  nodeCount: number;
}

/**
 * Evaluates a full 3D AST scalar grid around the fire source (X, Y in [-18, 18] m, Z in [0.4, 20] m).
 * For Tier 1 (axisymmetric worst-case), evaluates a fast 2D (r, z) lookup table and revolves into 3D.
 */
export function evaluateAstGrid3D(
  windParams: WindParams,
  fireParams: FireParams,
  tierMode: TierMode,
  hrrMW: number,
  windSpeedMs: number,
  windDirDeg: number,
  resolution: { nx: number; ny: number; nz: number } = { nx: 19, ny: 19, nz: 12 }
): AstGrid3D {
  const { nx, ny, nz } = resolution;
  const xMin = -18;
  const xMax = 18;
  const yMin = -18;
  const yMax = 18;
  const zMin = 0.4;
  const zMax = 20.0;

  const values = new Float32Array(nx * ny * nz);
  const evalOpts: PlumeEvalOptions = {
    useForcedConvectionCooling: tierMode === 'tier4',
    enableSoffitCeilingJet:
      fireParams.firePosition === 'under-deck' && fireParams.enableSoffitCeilingJet,
    deckClearanceM: fireParams.deckClearanceM,
    fuelTypeId: fireParams.fuelTypeId,
  };

  // Reference state at fire centerline to capture flame height and tilt
  const refCenter = evaluatePlumePoint(
    { x: 0, y: 0, z: 3 },
    hrrMW,
    fireParams.diameterM,
    fireParams.radiativeFraction,
    windSpeedMs,
    windDirDeg,
    windParams.ambientTempC,
    evalOpts
  );

  const fireY = fireParams.fireOffsetYM;

  if (tierMode === 'tier1') {
    const nr = 28;
    const rMax = Math.hypot(xMax, yMax + Math.abs(fireY));
    const rzTable = new Float32Array(nr * nz);

    for (let iz = 0; iz < nz; iz++) {
      const z = zMin + (iz / (nz - 1)) * (zMax - zMin);
      for (let ir = 0; ir < nr; ir++) {
        const r = (ir / (nr - 1)) * rMax;
        rzTable[iz * nr + ir] = evaluateTier1WorstCasePoint(
          { x: r, y: 0, z },
          hrrMW,
          fireParams.diameterM,
          fireParams.radiativeFraction,
          windParams.maxEnvelopeWind,
          windParams.ambientTempC,
          evalOpts
        ).state.astC;
      }
    }

    for (let iz = 0; iz < nz; iz++) {
      const rowOffset = iz * nr;
      for (let iy = 0; iy < ny; iy++) {
        const yRel = yMin + (iy / (ny - 1)) * (yMax - yMin) - fireY;
        for (let ix = 0; ix < nx; ix++) {
          const x = xMin + (ix / (nx - 1)) * (xMax - xMin);
          const r = Math.hypot(x, yRel);
          const fIdx = Math.min(nr - 1, (r / rMax) * (nr - 1));
          const lo = Math.floor(fIdx);
          const hi = Math.min(nr - 1, lo + 1);
          const frac = fIdx - lo;
          values[(iz * ny + iy) * nx + ix] =
            rzTable[rowOffset + lo] * (1 - frac) + rzTable[rowOffset + hi] * frac;
        }
      }
    }
  } else {
    for (let iz = 0; iz < nz; iz++) {
      const z = zMin + (iz / (nz - 1)) * (zMax - zMin);
      for (let iy = 0; iy < ny; iy++) {
        const yRel = yMin + (iy / (ny - 1)) * (yMax - yMin) - fireY;
        for (let ix = 0; ix < nx; ix++) {
          const x = xMin + (ix / (nx - 1)) * (xMax - xMin);
          values[(iz * ny + iy) * nx + ix] = evaluatePlumePoint(
            { x, y: yRel, z },
            hrrMW,
            fireParams.diameterM,
            fireParams.radiativeFraction,
            windSpeedMs,
            windDirDeg,
            windParams.ambientTempC,
            evalOpts
          ).astC;
        }
      }
    }
  }

  return {
    nx,
    ny,
    nz,
    xMin,
    xMax,
    yMin,
    yMax,
    zMin,
    zMax,
    values,
    flameHeightM: refCenter.flameHeightM,
    tiltDeg: refCenter.tiltDeg,
    windDirDeg,
    windSpeedMs,
  };
}

/**
 * Fast hoisted 3D statistical ensemble AST solver across N wind samples during steady peak burning.
 * Produces stationary, substrate-independent 3D fields for Mean (μ), Std (σ), Mean+1σ, Mean+2σ
 * (physically bounded by Tier 1 cap), and non-parametric P95 across every node in the 3D grid.
 */
export function evaluateAstStatGrid3D(
  windParams: WindParams,
  fireParams: FireParams,
  tierMode: TierMode,
  seed: number,
  sampleCount = 36,
  resolution: { nx: number; ny: number; nz: number } = { nx: 17, ny: 17, nz: 11 }
): AstStatGrid3DBundle {
  const { nx, ny, nz } = resolution;
  const xMin = -18;
  const xMax = 18;
  const yMin = -18;
  const yMax = 18;
  const zMin = 0.4;
  const zMax = 20.0;
  const totalNodes = nx * ny * nz;

  const deckMeanWindMs = computeDeckMeanWind(windParams);
  const evalOpts: PlumeEvalOptions = {
    useForcedConvectionCooling: tierMode === 'tier4',
    enableSoffitCeilingJet:
      fireParams.firePosition === 'under-deck' && fireParams.enableSoffitCeilingJet,
    deckClearanceM: fireParams.deckClearanceM,
    fuelTypeId: fireParams.fuelTypeId,
  };

  // Compute axisymmetric Tier 1 physical upper bound on this exact grid
  const tier1Grid = evaluateAstGrid3D(
    windParams,
    fireParams,
    'tier1',
    fireParams.hrrMW,
    deckMeanWindMs,
    windParams.prevailingDirDeg,
    resolution
  );
  const tier1Cap = tier1Grid.values;

  const meanRef = evaluatePlumePoint(
    { x: 0, y: 0, z: 3 },
    fireParams.hrrMW,
    fireParams.diameterM,
    fireParams.radiativeFraction,
    deckMeanWindMs,
    windParams.prevailingDirDeg,
    windParams.ambientTempC,
    evalOpts
  );

  // If Tier 1 is explicitly selected, all statistical fields collapse onto the deterministic worst-case envelope
  if (tierMode === 'tier1') {
    const zeros = new Float32Array(totalNodes);
    return {
      nx,
      ny,
      nz,
      xMin,
      xMax,
      yMin,
      yMax,
      zMin,
      zMax,
      sampleCount: 1,
      mean: new Float32Array(tier1Cap),
      std: zeros,
      meanPlus1Sigma: new Float32Array(tier1Cap),
      meanPlus2Sigma: new Float32Array(tier1Cap),
      p95: new Float32Array(tier1Cap),
      tier1Cap,
      flameHeightM: meanRef.flameHeightM,
      meanTiltDeg: 0,
      deckMeanWindMs,
      prevailingDirDeg: windParams.prevailingDirDeg,
      capped2SigmaNodes: 0,
    };
  }

  // Draw wind samples from independent synthetic realizations matching Tiers 2/3/4
  const fixedDir = tierMode === 'tier2';
  const useForcedCooling = tierMode === 'tier4';
  const windSamples: Array<{ speedMs: number; dirDeg: number }> = [];
  const sampleTimes = [0, 300, 600, 900];
  const runsNeeded = Math.max(8, Math.ceil(sampleCount / 2));

  for (let r = 0; r < runsNeeded && windSamples.length < sampleCount; r++) {
    const series = generateSyntheticWindSeries(
      windParams,
      sampleTimes,
      fixedDir,
      seed + (fixedDir ? 10007 : 50021) + r * 997
    );
    windSamples.push({ speedMs: series[1].speedMs, dirDeg: series[1].dirDeg });
    if (windSamples.length < sampleCount) {
      windSamples.push({ speedMs: series[3].speedMs, dirDeg: series[3].dirDeg });
    }
  }

  const nSamples = windSamples.length;
  const allSamples = new Float32Array(nSamples * totalNodes);

  // Hoist fire-invariant constants outside the 3D loop for millisecond execution
  const Qkw = Math.max(50, fireParams.hrrMW * 1000);
  const D = Math.max(0.5, fireParams.diameterM);
  const TinfK = windParams.ambientTempC + 273.15;
  const rhoInf = 353 / TinfK;
  const Lf = Math.max(0.75 * D, 0.235 * Math.pow(Qkw, 0.4) - 1.02 * D);
  const z0 = 0.083 * Math.pow(Qkw, 0.4) - 1.02 * D;
  const uChar = Math.pow((GRAVITY * Qkw) / (rhoInf * CP_AIR_KJ * TinfK * D), 1 / 3);
  const fuel = getFuelSpec(fireParams.fuelTypeId);
  const sootAtten = D > 4 ? 1 - fuel.smokeBlockageFactor * Math.min(1, (D - 4) / 10) : 1;
  const deltaTFlame = fuel.flameCoreDeltaTK * (0.92 + 0.08 * sootAtten);
  const flameTempK = TinfK + deltaTFlame;
  const flameRadius = 0.46 * D;
  const flameRadiusSqMin = flameRadius * flameRadius * 0.9;
  const flameEmissivity = (1 - Math.exp(-fuel.kBeta * 0.25 * D)) * sootAtten;
  const blackbodyFlameFlux = flameEmissivity * STEFAN_BOLTZMANN * Math.pow(flameTempK, 4);
  const ambientRadFlux = STEFAN_BOLTZMANN * Math.pow(TinfK, 4);
  const maxFluxDelta = blackbodyFlameFlux - ambientRadFlux;
  const QcKw = (1 - fireParams.radiativeFraction) * Qkw;
  const Qc04 = Math.pow(QcKw, 0.4);
  const numSeg = 6;
  const segPowerDiv4Pi = (fireParams.radiativeFraction * Qkw * 1000) / (numSeg * 4 * Math.PI);

  const xs = new Float32Array(nx);
  const ys = new Float32Array(ny);
  const zs = new Float32Array(nz);
  const fireY = fireParams.fireOffsetYM;
  for (let ix = 0; ix < nx; ix++) xs[ix] = xMin + (ix / (nx - 1)) * (xMax - xMin);
  for (let iy = 0; iy < ny; iy++) ys[iy] = yMin + (iy / (ny - 1)) * (yMax - yMin) - fireY;
  for (let iz = 0; iz < nz; iz++) zs[iz] = zMin + (iz / (nz - 1)) * (zMax - zMin);

  const segX = new Float32Array(numSeg);
  const segY = new Float32Array(numSeg);
  const segZ = new Float32Array(numSeg);

  for (let si = 0; si < nSamples; si++) {
    const ws = windSamples[si];
    const uStar = Math.max(0, ws.speedMs) / Math.max(0.2, uChar);
    const cosTheta = uStar <= 1.0 ? 1.0 : Math.max(0.22, Math.pow(uStar, -0.5));
    const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
    const dirRad = (ws.dirDeg * Math.PI) / 180;
    const ex = sinTheta * Math.cos(dirRad);
    const ey = sinTheta * Math.sin(dirRad);
    const ez = cosTheta;

    const entrainmentDilution = 1 / (1 + 0.14 * Math.max(0, uStar - 1));
    const widthSlope = 0.125 * (1 + 0.16 * Math.max(0, uStar - 1));
    const baseOffset = si * totalNodes;

    for (let k = 0; k < numSeg; k++) {
      const sSeg = ((k + 0.5) / numSeg) * Lf * 0.92;
      segX[k] = sSeg * ex;
      segY[k] = sSeg * ey;
      segZ[k] = sSeg * ez;
    }

    const useCj =
      fireParams.firePosition === 'under-deck' &&
      fireParams.enableSoffitCeilingJet &&
      fireParams.deckClearanceM > 1.5;
    const H = fireParams.deckClearanceM;
    const tanTheta = sinTheta / Math.max(0.22, cosTheta);
    const xImp = tanTheta * H * Math.cos(dirRad);
    const yImp = tanTheta * H * Math.sin(dirRad);
    const cjWindDilute = 1 / (1 + 0.12 * Math.max(0, uStar - 1));

    for (let iz = 0; iz < nz; iz++) {
      const pz = zs[iz];
      const zInCj = useCj && pz <= H + 0.8 && pz >= H - 3.2;
      const vertWeight = zInCj ? Math.exp(-Math.pow(Math.abs(H - pz) / 1.15, 2)) : 0;

      for (let iy = 0; iy < ny; iy++) {
        const py = ys[iy];
        for (let ix = 0; ix < nx; ix++) {
          const px = xs[ix];
          const s = px * ex + py * ey + pz * ez;
          const dx = px - s * ex;
          const dy = py - s * ey;
          const dz = pz - s * ez;
          const rPerp = Math.sqrt(dx * dx + dy * dy + dz * dz);

          let deltaT0 = 0;
          if (s > -0.5 * D) {
            const sPos = s > 0.1 ? s : 0.1;
            if (sPos <= 0.58 * Lf) {
              deltaT0 = deltaTFlame;
            } else {
              const sEff = Math.max(0.6, sPos - z0);
              const hDt = 25.0 * Math.pow(Qc04 / sEff, 5 / 3);
              deltaT0 = Math.min(deltaTFlame, hDt * entrainmentDilution);
            }
            if (s < 0) deltaT0 *= Math.exp(-Math.pow(s / (0.35 * D), 2));
          }

          const bT = Math.max(0.4, 0.52 * D + widthSlope * (s > 0 ? s : 0));
          let gasTempRiseK = deltaT0 * Math.exp(-Math.pow(rPerp / bT, 2));

          let cjRadExtra = 0;
          if (zInCj) {
            const rImp = Math.hypot(px - xImp, py - yImp);
            const rRatio = rImp / H;
            const rawAlpert =
              rRatio <= 0.18
                ? (16.9 * Math.pow(Qkw, 2 / 3)) / Math.pow(H, 5 / 3)
                : (5.38 * Math.pow(Qkw / Math.max(0.5, rImp), 2 / 3)) / H;
            const cjDeltaT = Math.min(deltaTFlame * 0.92, rawAlpert * cjWindDilute) * vertWeight;
            if (cjDeltaT > gasTempRiseK) gasTempRiseK = cjDeltaT;
            if (cjDeltaT > 60) {
              const tCjK = TinfK + cjDeltaT;
              cjRadExtra = 0.35 * STEFAN_BOLTZMANN * (Math.pow(tCjK, 4) - Math.pow(TinfK, 4));
            }
          }

          let radSumW = 0;
          for (let k = 0; k < numSeg; k++) {
            const ddx = px - segX[k];
            const ddy = py - segY[k];
            const ddz = pz - segZ[k];
            const distSq = ddx * ddx + ddy * ddy + ddz * ddz;
            radSumW += segPowerDiv4Pi / (distSq > flameRadiusSqMin ? distSq : flameRadiusSqMin);
          }

          let flameImm = 0;
          if (s >= -0.2 * D && s <= Lf * 1.05) {
            const rOver = rPerp - flameRadius * 0.85;
            const radialImm = rOver <= 0 ? 1 : Math.exp(-Math.pow(rOver / (0.45 * D), 2));
            const axialImm = s <= 0.82 * Lf ? 1 : Math.max(0, 1 - (s - 0.82 * Lf) / (0.25 * Lf));
            flameImm = radialImm * axialImm;
          }

          const incFlux =
            ambientRadFlux + Math.min(maxFluxDelta, Math.max(radSumW + cjRadExtra, flameImm * maxFluxDelta));
          const hcUsed = useForcedCooling
            ? computeForcedConvectionHc(ws.speedMs, gasTempRiseK)
            : STANDARD_HC_FIRE;
          const { astK } = solveAstClosedFormK(TinfK + gasTempRiseK, incFlux, 0.7, hcUsed);

          allSamples[baseOffset + (iz * ny + iy) * nx + ix] = astK - 273.15;
        }
      }
    }
  }

  // Aggregate Mean, Std, Mean+1σ, Mean+2σ (capped at Tier 1), and P95 at every 3D node
  const mean = new Float32Array(totalNodes);
  const std = new Float32Array(totalNodes);
  const meanPlus1Sigma = new Float32Array(totalNodes);
  const meanPlus2Sigma = new Float32Array(totalNodes);
  const p95 = new Float32Array(totalNodes);
  const col = new Float32Array(nSamples);
  let capped2SigmaNodes = 0;

  for (let idx = 0; idx < totalNodes; idx++) {
    let sum = 0;
    for (let si = 0; si < nSamples; si++) {
      const v = allSamples[si * totalNodes + idx];
      col[si] = v;
      sum += v;
    }
    const mu = sum / nSamples;
    let sqDiff = 0;
    for (let si = 0; si < nSamples; si++) {
      const d = col[si] - mu;
      sqDiff += d * d;
    }
    const sigma = Math.sqrt(sqDiff / Math.max(1, nSamples - 1));
    col.sort();

    const p95Pos = (nSamples - 1) * 0.95;
    const lo = Math.floor(p95Pos);
    const hi = Math.ceil(p95Pos);
    const p95Val = lo === hi ? col[lo] : col[lo] + (col[hi] - col[lo]) * (p95Pos - lo);

    const cap = tier1Cap[idx];
    const raw2s = mu + 2 * sigma;
    if (raw2s > cap) capped2SigmaNodes++;

    mean[idx] = mu;
    std[idx] = sigma;
    meanPlus1Sigma[idx] = Math.min(cap, mu + sigma);
    meanPlus2Sigma[idx] = Math.min(cap, raw2s);
    p95[idx] = p95Val;
  }

  return {
    nx,
    ny,
    nz,
    xMin,
    xMax,
    yMin,
    yMax,
    zMin,
    zMax,
    sampleCount: nSamples,
    mean,
    std,
    meanPlus1Sigma,
    meanPlus2Sigma,
    p95,
    tier1Cap,
    flameHeightM: meanRef.flameHeightM,
    meanTiltDeg: meanRef.tiltDeg,
    deckMeanWindMs,
    prevailingDirDeg: windParams.prevailingDirDeg,
    capped2SigmaNodes,
  };
}

/**
 * Exports the complete substrate-independent 3D statistical AST grid (Mean, Std, μ+1σ, μ+2σ, P95, Tier 1 Cap)
 * to CSV ready for mapping onto any structural bridge model (steel, concrete, cables) in downstream FEM solvers.
 */
export function buildStatisticalGridCsv(bundle: AstStatGrid3DBundle): string {
  const { nx, ny, nz, xMin, xMax, yMin, yMax, zMin, zMax } = bundle;
  const lines: string[] = [
    'node_id,x_m,y_m,z_m,ast_mean_C,ast_std_C,ast_mean_plus_1sigma_C,ast_mean_plus_2sigma_C,ast_p95_C,ast_tier1_cap_C',
  ];

  let nodeId = 1;
  for (let iz = 0; iz < nz; iz++) {
    const z = zMin + (iz / (nz - 1)) * (zMax - zMin);
    for (let iy = 0; iy < ny; iy++) {
      const y = yMin + (iy / (ny - 1)) * (yMax - yMin);
      for (let ix = 0; ix < nx; ix++) {
        const x = xMin + (ix / (nx - 1)) * (xMax - xMin);
        const idx = (iz * ny + iy) * nx + ix;
        lines.push(
          `N${nodeId},${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)},${bundle.mean[idx].toFixed(1)},${bundle.std[idx].toFixed(1)},${bundle.meanPlus1Sigma[idx].toFixed(1)},${bundle.meanPlus2Sigma[idx].toFixed(1)},${bundle.p95[idx].toFixed(1)},${bundle.tier1Cap[idx].toFixed(1)}`
        );
        nodeId++;
      }
    }
  }
  return lines.join('\n');
}

/**
 * Computes volumetric iso-contour statistics and horizontal thermal reach across the 3D AST grid.
 */
export function computeGrid3DMetrics(
  grid: AstGrid3D,
  deckClearanceM: number,
  fireOffsetYM = 0
): Grid3DMetrics {
  const { nx, ny, nz, xMin, xMax, yMin, yMax, zMin, zMax, values } = grid;
  const dx = (xMax - xMin) / (nx - 1);
  const dy = (yMax - yMin) / (ny - 1);
  const dz = (zMax - zMin) / (nz - 1);
  const voxelVol = dx * dy * dz;

  const volumesM3: Record<string, number> = {};
  for (const level of AST_CONTOUR_LEVELS) {
    volumesM3[level.id] = 0;
  }

  let maxAstC = -Infinity;
  let deckSoffitPeakAstC = -Infinity;
  let maxReach600M = 0;
  let maxReach200M = 0;

  const deckIz = Math.max(
    0,
    Math.min(nz - 1, Math.round(((deckClearanceM - zMin) / (zMax - zMin)) * (nz - 1)))
  );

  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      const y = yMin + (iy / (ny - 1)) * (yMax - yMin);
      for (let ix = 0; ix < nx; ix++) {
        const x = xMin + (ix / (nx - 1)) * (xMax - xMin);
        const val = values[(iz * ny + iy) * nx + ix];
        if (val > maxAstC) maxAstC = val;
        if (iz === deckIz && val > deckSoffitPeakAstC) deckSoffitPeakAstC = val;

        const r = Math.hypot(x, y - fireOffsetYM);
        if (val >= 600 && r > maxReach600M) maxReach600M = r;
        if (val >= 200 && r > maxReach200M) maxReach200M = r;

        for (const level of AST_CONTOUR_LEVELS) {
          if (val >= level.thresholdC) {
            volumesM3[level.id] += voxelVol;
          }
        }
      }
    }
  }

  return {
    maxAstC,
    deckSoffitPeakAstC,
    volumesM3,
    maxReach600M,
    maxReach200M,
    nodeCount: nx * ny * nz,
  };
}

// 6-tetrahedra Kuhn triangulation of a unit voxel cube (watertight across shared faces)
const CUBE_TETS: ReadonlyArray<[number, number, number, number]> = [
  [0, 5, 1, 6],
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
];

const CUBE_CORNERS: ReadonlyArray<[number, number, number]> = [
  [0, 0, 0], // 0
  [1, 0, 0], // 1
  [1, 1, 0], // 2
  [0, 1, 0], // 3
  [0, 0, 1], // 4
  [1, 0, 1], // 5
  [1, 1, 1], // 6
  [0, 1, 1], // 7
];

/**
 * Watertight Marching-Tetrahedra 3D iso-surface extractor.
 * Outputs Three.js world-space coordinates: (X_eng, Z_eng, -Y_eng) so +Y is elevation UP,
 * along with outward-oriented smooth gradient normals.
 */
export function extractIsoSurfaceMarchingTetrahedra(
  grid: AstGrid3D,
  isoValue: number
): { positions: Float32Array; normals: Float32Array } {
  const { nx, ny, nz, xMin, xMax, yMin, yMax, zMin, zMax, values } = grid;
  const dx = (xMax - xMin) / (nx - 1);
  const dy = (yMax - yMin) / (ny - 1);
  const dz = (zMax - zMin) / (nz - 1);

  const sample = (ix: number, iy: number, iz: number) =>
    values[(iz * ny + iy) * nx + ix];

  // Central-difference gradient in engineering coordinates (pointing toward HIGHER AST; negate for outward normal)
  const sampleGrad = (ix: number, iy: number, iz: number): [number, number, number] => {
    const ix0 = Math.max(0, ix - 1);
    const ix1 = Math.min(nx - 1, ix + 1);
    const iy0 = Math.max(0, iy - 1);
    const iy1 = Math.min(ny - 1, iy + 1);
    const iz0 = Math.max(0, iz - 1);
    const iz1 = Math.min(nz - 1, iz + 1);
    const gx = (sample(ix1, iy, iz) - sample(ix0, iy, iz)) / Math.max(1e-4, (ix1 - ix0) * dx);
    const gy = (sample(ix, iy1, iz) - sample(ix, iy0, iz)) / Math.max(1e-4, (iy1 - iy0) * dy);
    const gz = (sample(ix, iy, iz1) - sample(ix, iy, iz0)) / Math.max(1e-4, (iz1 - iz0) * dz);
    return [-gx, -gy, -gz];
  };

  const posList: number[] = [];
  const normList: number[] = [];

  const cornerPos: Array<[number, number, number]> = new Array(8);
  const cornerVal = new Float32Array(8);
  const cornerGrad: Array<[number, number, number]> = new Array(8);

  const interpEdge = (
    a: number,
    b: number
  ): { p: [number, number, number]; n: [number, number, number] } => {
    const va = cornerVal[a];
    const vb = cornerVal[b];
    const denom = vb - va;
    const t = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, (isoValue - va) / denom)) : 0.5;
    const pa = cornerPos[a];
    const pb = cornerPos[b];
    const ga = cornerGrad[a];
    const gb = cornerGrad[b];

    // Map engineering (x, y, z_up) -> Three.js (x, z_up, -y)
    const ex = pa[0] + t * (pb[0] - pa[0]);
    const ey = pa[1] + t * (pb[1] - pa[1]);
    const ez = pa[2] + t * (pb[2] - pa[2]);

    const nxE = ga[0] + t * (gb[0] - ga[0]);
    const nyE = ga[1] + t * (gb[1] - ga[1]);
    const nzE = ga[2] + t * (gb[2] - ga[2]);
    const len = Math.hypot(nxE, nyE, nzE) || 1;

    return {
      p: [ex, ez, -ey],
      n: [nxE / len, nzE / len, -nyE / len],
    };
  };

  const pushTri = (
    v0: { p: [number, number, number]; n: [number, number, number] },
    v1: { p: [number, number, number]; n: [number, number, number] },
    v2: { p: [number, number, number]; n: [number, number, number] }
  ) => {
    // Orient triangle consistently with average outward normal
    const e1x = v1.p[0] - v0.p[0];
    const e1y = v1.p[1] - v0.p[1];
    const e1z = v1.p[2] - v0.p[2];
    const e2x = v2.p[0] - v0.p[0];
    const e2y = v2.p[1] - v0.p[1];
    const e2z = v2.p[2] - v0.p[2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const avgNx = v0.n[0] + v1.n[0] + v2.n[0];
    const avgNy = v0.n[1] + v1.n[1] + v2.n[1];
    const avgNz = v0.n[2] + v1.n[2] + v2.n[2];

    const dot = cx * avgNx + cy * avgNy + cz * avgNz;
    const a = v0;
    const b = dot >= 0 ? v1 : v2;
    const c = dot >= 0 ? v2 : v1;

    posList.push(a.p[0], a.p[1], a.p[2], b.p[0], b.p[1], b.p[2], c.p[0], c.p[1], c.p[2]);
    normList.push(a.n[0], a.n[1], a.n[2], b.n[0], b.n[1], b.n[2], c.n[0], c.n[1], c.n[2]);
  };

  for (let iz = 0; iz < nz - 1; iz++) {
    for (let iy = 0; iy < ny - 1; iy++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        let minV = Infinity;
        let maxV = -Infinity;

        for (let c = 0; c < 8; c++) {
          const cx = ix + CUBE_CORNERS[c][0];
          const cy = iy + CUBE_CORNERS[c][1];
          const cz = iz + CUBE_CORNERS[c][2];
          const v = sample(cx, cy, cz);
          cornerVal[c] = v;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }

        // Fast skip voxels that do not straddle isoValue
        if (isoValue < minV || isoValue > maxV) continue;

        for (let c = 0; c < 8; c++) {
          const cx = ix + CUBE_CORNERS[c][0];
          const cy = iy + CUBE_CORNERS[c][1];
          const cz = iz + CUBE_CORNERS[c][2];
          cornerPos[c] = [xMin + cx * dx, yMin + cy * dy, zMin + cz * dz];
          cornerGrad[c] = sampleGrad(cx, cy, cz);
        }

        for (let t = 0; t < 6; t++) {
          const tet = CUBE_TETS[t];
          const inside: number[] = [];
          const outside: number[] = [];
          for (let k = 0; k < 4; k++) {
            const idx = tet[k];
            if (cornerVal[idx] >= isoValue) inside.push(idx);
            else outside.push(idx);
          }

          if (inside.length === 1) {
            const i0 = inside[0];
            const v0 = interpEdge(i0, outside[0]);
            const v1 = interpEdge(i0, outside[1]);
            const v2 = interpEdge(i0, outside[2]);
            pushTri(v0, v1, v2);
          } else if (inside.length === 3) {
            const o0 = outside[0];
            const v0 = interpEdge(inside[0], o0);
            const v1 = interpEdge(inside[1], o0);
            const v2 = interpEdge(inside[2], o0);
            pushTri(v0, v1, v2);
          } else if (inside.length === 2) {
            const i0 = inside[0];
            const i1 = inside[1];
            const o0 = outside[0];
            const o1 = outside[1];
            const a = interpEdge(i0, o0);
            const b = interpEdge(i0, o1);
            const c = interpEdge(i1, o1);
            const d = interpEdge(i1, o0);
            pushTri(a, b, c);
            pushTri(a, c, d);
          }
        }
      }
    }
  }

  return {
    positions: new Float32Array(posList),
    normals: new Float32Array(normList),
  };
}

/**
 * Generates a full 4D spatio-temporal CSV table AST(x, y, z, t) across a 3D structural grid
 * around the fire source (9 x 9 x 6 = 486 nodes x 25 time steps) for FEM import (Abaqus/OpenSees/SAFIR).
 */
export function buildFullGridTimeHistoryCsv(
  windParams: WindParams,
  fireParams: FireParams,
  tierMode: TierMode,
  timesSec: number[],
  sampleWind: WindTimeStep[]
): string {
  const xs = [-16, -12, -8, -4, 0, 4, 8, 12, 16];
  const ys = [-16, -12, -8, -4, 0, 4, 8, 12, 16];
  const zs = [1, 3, 6, 9, 12, 16];
  const evalOpts: PlumeEvalOptions = {
    useForcedConvectionCooling: tierMode === 'tier4',
    enableSoffitCeilingJet:
      fireParams.firePosition === 'under-deck' && fireParams.enableSoffitCeilingJet,
    deckClearanceM: fireParams.deckClearanceM,
    fuelTypeId: fireParams.fuelTypeId,
  };

  // Sample ~23 evenly spaced time steps over fire duration for manageable FEM CSV size (~11k rows)
  const stride = Math.max(1, Math.floor(timesSec.length / 22));
  const timeIndices: number[] = [];
  for (let i = 0; i < timesSec.length; i += stride) timeIndices.push(i);
  if (timeIndices[timeIndices.length - 1] !== timesSec.length - 1) {
    timeIndices.push(timesSec.length - 1);
  }

  const lines: string[] = [
    'node_id,x_m,y_m,z_m,time_min,wind_speed_ms,wind_dir_deg,gas_temp_C,incident_flux_kWm2,hc_Wm2K,ast_C',
  ];

  let nodeId = 1;
  for (const z of zs) {
    for (const y of ys) {
      for (const x of xs) {
        const probe = { x, y: y - fireParams.fireOffsetYM, z };
        for (const ti of timeIndices) {
          const tSec = timesSec[ti];
          const hrr = evaluateHrrMW(fireParams, tSec);
          let st;
          let uUsed = 0;
          let dirUsed = 0;
          if (tierMode === 'tier1') {
            const best = evaluateTier1WorstCasePoint(
              probe,
              hrr,
              fireParams.diameterM,
              fireParams.radiativeFraction,
              windParams.maxEnvelopeWind,
              windParams.ambientTempC,
              evalOpts
            );
            st = best.state;
            uUsed = best.optimalWindMs;
            dirUsed = best.optimalDirDeg;
          } else {
            const w = sampleWind[ti] ?? sampleWind[0];
            uUsed = w?.speedMs ?? 0;
            dirUsed = w?.dirDeg ?? windParams.prevailingDirDeg;
            st = evaluatePlumePoint(
              probe,
              hrr,
              fireParams.diameterM,
              fireParams.radiativeFraction,
              uUsed,
              dirUsed,
              windParams.ambientTempC,
              evalOpts
            );
          }

          lines.push(
            `N${nodeId},${x},${y},${z},${(tSec / 60).toFixed(2)},${uUsed.toFixed(2)},${dirUsed.toFixed(1)},${st.gasTempC.toFixed(1)},${st.incidentFluxKwM2.toFixed(2)},${st.hcUsedWm2K.toFixed(1)},${st.astC.toFixed(1)}`
          );
        }
        nodeId++;
      }
    }
  }

  return lines.join('\n');
}
