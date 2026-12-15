import {
  evaluatePlumePoint,
  evaluateTier1WorstCasePoint,
  type PlumeEvalOptions,
} from './plumeAstModel';
import { derivePoolDiameterM, FUEL_SPECS, getFuelSpec } from './presets';
import type { FireParams, FuelTypeId, WindParams } from './types';
import { generateSyntheticWindSeries } from './windModel';

export type ScreeningBasis = 'tier1' | 'tier3_p95' | 'tier4_p95';

export interface ScreeningThreshold {
  id: string;
  label: string;
  shortLabel: string;
  category: 'Life Safety' | 'Bridge Accessories' | 'Structure';
  astThresholdC: number;
  fluxEquivKwM2: string;
  colorHex: string;
  meaning: string;
  durationNote: string;
}

/**
 * Calibrated practical AST screening thresholds for bridge fires.
 * One-way conservative gate: peak AST below threshold => PASS (no sustained damage / ignition).
 */
export const SCREENING_THRESHOLDS: ScreeningThreshold[] = [
  {
    id: 'public',
    label: 'Public / Pedestrians',
    shortLabel: 'Public (80°C)',
    category: 'Life Safety',
    astThresholdC: 80,
    fluxEquivKwM2: '~2.5 kW/m²',
    colorHex: '#0284C7',
    meaning: 'Unprotected evacuation / thermal pain onset (~30 s)',
    durationNote: 'Thermal radiation only; downwind smoke/visibility governs further.',
  },
  {
    id: 'firefighter',
    label: 'Firefighters (Turnout Gear)',
    shortLabel: 'Firefighter (150°C)',
    category: 'Life Safety',
    astThresholdC: 150,
    fluxEquivKwM2: '~5–6 kW/m²',
    colorHex: '#0891B2',
    meaning: 'Sustained hose-line working stand-off in turnout gear',
    durationNote: 'Short emergency approach possible up to ~200 °C (~10 kW/m²).',
  },
  {
    id: 'bearings',
    label: 'Elastomeric Bearings & Joints',
    shortLabel: 'Bearings (200°C)',
    category: 'Bridge Accessories',
    astThresholdC: 200,
    fluxEquivKwM2: '~9–10 kW/m²',
    colorHex: '#16A34A',
    meaning: 'Neoprene / elastomeric bearing degradation & deck seating risk',
    durationNote: 'Often damaged well before primary steel girders.',
  },
  {
    id: 'cables',
    label: 'Electrical Cables / Vehicle Spread',
    shortLabel: 'Cables (280°C)',
    category: 'Bridge Accessories',
    astThresholdC: 280,
    fluxEquivKwM2: '~15 kW/m²',
    colorHex: '#CA8A04',
    meaning: 'No piloted cable-jacket ignition or adjacent vehicle spread below 280 °C',
    durationNote: 'Applies to PVC/XLPE utility conduits and HDPE cable ducts.',
  },
  {
    id: 'stay-concrete',
    label: 'Stay Cables / Concrete Spalling',
    shortLabel: 'Concrete/Stay (380°C)',
    category: 'Structure',
    astThresholdC: 380,
    fluxEquivKwM2: '~25 kW/m²',
    colorHex: '#EA580C',
    meaning: 'Prestressing strand relaxation & moist concrete spalling screening gate',
    durationNote: 'Rebar strength loss at 40–50 mm cover needs higher sustained exposure.',
  },
  {
    id: 'steel-damage',
    label: 'Unprotected Steel — No Yield Loss',
    shortLabel: 'Steel Pass (500°C)',
    category: 'Structure',
    astThresholdC: 500,
    fluxEquivKwM2: '~42 kW/m²',
    colorHex: '#DC2626',
    meaning: 'No sustained structural yield loss (Eurocode 3 screening pass gate)',
    durationNote: 'Strictly conservative regardless of section factor Am/V or duration.',
  },
  {
    id: 'steel-crit',
    label: 'Unprotected Steel — Critical Zone',
    shortLabel: 'Steel Crit (600°C)',
    category: 'Structure',
    astThresholdC: 600,
    fluxEquivKwM2: '~60 kW/m²',
    colorHex: '#7F1D1D',
    meaning: 'Loaded girder critical temperature regime — detailed thermal check required',
    durationNote: 'Actual failure depends on fire duration vs. thermal mass (Am/V).',
  },
];

export const SWEEP_HRR_MW = [10, 20, 30, 50, 75, 100, 150];

export interface StandoffScenarioRow {
  hrrMW: number;
  diameterM: number;
  flameHeightM: number;
  peakAstAtOriginC: number;
  standoffCenterM: Record<string, number>;
  standoffEdgeM: Record<string, number>;
}

export interface FuelComparisonRow {
  fuelId: FuelTypeId;
  fuelName: string;
  shortName: string;
  heatFluxMWm2: number;
  diameterM: number;
  flameHeightM: number;
  peakAstAtOriginC: number;
  standoffCenterM: Record<string, number>;
  standoffEdgeM: Record<string, number>;
}

export interface MasterCurveSeries {
  hrrMW: number;
  flameHeightM: number;
  points: Array<{ rOverLf: number; rM: number; astC: number }>;
}

export interface FittedStandoffLaw {
  thresholdId: string;
  thresholdLabel: string;
  astThresholdC: number;
  kNominal: number;
  kConservative: number;
  exponentAlpha: number;
  rSquared: number;
  maxAbsErrorM: number;
  valid: boolean;
}

export interface FittedMasterDecayEquation {
  deltaTMaxC: number;
  paramA: number;
  paramB: number;
  rSquared: number;
  rmseC: number;
  upperMarginC: number;
}

export interface DesignScreeningOutput {
  fuelId: FuelTypeId;
  zEvalM: number;
  basis: ScreeningBasis;
  scenarioRows: StandoffScenarioRow[];
  fuelComparisonRows: FuelComparisonRow[];
  masterCurves: MasterCurveSeries[];
  fittedStandoffLaws: FittedStandoffLaw[];
  fittedMasterEquation: FittedMasterDecayEquation;
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Generates a compact representative ensemble of wind states for P95 screening sweeps.
 */
function buildScreeningWindSamples(
  windParams: WindParams,
  seed: number,
  sampleCount = 28
): Array<{ speedMs: number; dirDeg: number }> {
  const samples: Array<{ speedMs: number; dirDeg: number }> = [];
  const times = [0, 300, 600, 900];
  const runs = Math.ceil(sampleCount / 2);
  for (let r = 0; r < runs && samples.length < sampleCount; r++) {
    const s = generateSyntheticWindSeries(windParams, times, false, seed + 61001 + r * 733);
    samples.push({ speedMs: s[1].speedMs, dirDeg: s[1].dirDeg });
    if (samples.length < sampleCount) {
      samples.push({ speedMs: s[3].speedMs, dirDeg: s[3].dirDeg });
    }
  }
  return samples;
}

/**
 * Evaluates AST along radial distance r (m) at elevation zEvalM for a single (fuel, Q) scenario
 * under Tier 1 (all-direction worst-case) or Tier 3/4 P95 (prevailing downwind axis).
 */
function evaluateRadialAst(
  rM: number,
  zEvalM: number,
  hrrMW: number,
  diameterM: number,
  fuelId: FuelTypeId,
  basis: ScreeningBasis,
  windParams: WindParams,
  fireParams: FireParams,
  windSamples: Array<{ speedMs: number; dirDeg: number }>
): number {
  const fuel = getFuelSpec(fuelId);
  const evalOpts: PlumeEvalOptions = {
    useForcedConvectionCooling: basis === 'tier4_p95',
    enableSoffitCeilingJet:
      fireParams.firePosition === 'under-deck' && fireParams.enableSoffitCeilingJet,
    deckClearanceM: fireParams.deckClearanceM,
    fuelTypeId: fuelId,
  };

  if (basis === 'tier1') {
    return evaluateTier1WorstCasePoint(
      { x: rM, y: 0, z: zEvalM },
      hrrMW,
      diameterM,
      fuel.radiativeFraction,
      windParams.maxEnvelopeWind,
      windParams.ambientTempC,
      evalOpts
    ).state.astC;
  }

  const dirRad = (windParams.prevailingDirDeg * Math.PI) / 180;
  const pt = { x: rM * Math.cos(dirRad), y: rM * Math.sin(dirRad), z: zEvalM };
  const vals = new Array<number>(windSamples.length);
  for (let i = 0; i < windSamples.length; i++) {
    const ws = windSamples[i];
    vals[i] = evaluatePlumePoint(
      pt,
      hrrMW,
      diameterM,
      fuel.radiativeFraction,
      ws.speedMs,
      ws.dirDeg,
      windParams.ambientTempC,
      evalOpts
    ).astC;
  }
  vals.sort((a, b) => a - b);
  return quantileSorted(vals, 0.95);
}

/**
 * Computes radial AST profile on a non-uniform grid r in [0, 65] m and extracts exact safe stand-off
 * distances for all thresholds via linear interpolation on the outermost downward crossing.
 */
function computeStandoffRow(
  hrrMW: number,
  fuelId: FuelTypeId,
  zEvalM: number,
  basis: ScreeningBasis,
  windParams: WindParams,
  fireParams: FireParams,
  windSamples: Array<{ speedMs: number; dirDeg: number }>
): {
  diameterM: number;
  flameHeightM: number;
  peakAstAtOriginC: number;
  standoffCenterM: Record<string, number>;
  standoffEdgeM: Record<string, number>;
  radialProfile: Array<{ rM: number; astC: number }>;
} {
  const diameterM = derivePoolDiameterM(hrrMW, fuelId);
  const Qkw = Math.max(50, hrrMW * 1000);
  const flameHeightM = Math.max(0.75 * diameterM, 0.235 * Math.pow(Qkw, 0.4) - 1.02 * diameterM);

  // Dense near-field + extended far-field radial grid (0 to 65 m)
  const radii = [
    0, 1, 2, 3, 4, 5, 6, 7.5, 9, 11, 13, 15, 18, 21, 25, 30, 36, 43, 52, 65,
  ];
  const radialProfile = radii.map((rM) => ({
    rM,
    astC: evaluateRadialAst(
      rM,
      zEvalM,
      hrrMW,
      diameterM,
      fuelId,
      basis,
      windParams,
      fireParams,
      windSamples
    ),
  }));

  const peakAstAtOriginC = Math.max(...radialProfile.map((p) => p.astC));
  const standoffCenterM: Record<string, number> = {};
  const standoffEdgeM: Record<string, number> = {};

  for (const th of SCREENING_THRESHOLDS) {
    // Find outermost index where AST >= threshold
    let lastAbove = -1;
    for (let i = 0; i < radialProfile.length; i++) {
      if (radialProfile[i].astC >= th.astThresholdC) {
        lastAbove = i;
      }
    }

    let rSafe = 0;
    if (lastAbove === -1) {
      rSafe = 0;
    } else if (lastAbove >= radialProfile.length - 1) {
      rSafe = radialProfile[radialProfile.length - 1].rM;
    } else {
      const p0 = radialProfile[lastAbove];
      const p1 = radialProfile[lastAbove + 1];
      const denom = p0.astC - p1.astC;
      const frac = denom > 1e-4 ? Math.max(0, Math.min(1, (p0.astC - th.astThresholdC) / denom)) : 0.5;
      rSafe = p0.rM + frac * (p1.rM - p0.rM);
    }

    standoffCenterM[th.id] = Number(rSafe.toFixed(1));
    standoffEdgeM[th.id] = Number(Math.max(0, rSafe - diameterM / 2).toFixed(1));
  }

  return {
    diameterM,
    flameHeightM,
    peakAstAtOriginC,
    standoffCenterM,
    standoffEdgeM,
    radialProfile,
  };
}

/**
 * Fits simplified power-law stand-off equation r_safe = k * Q^alpha via log-linear OLS
 * and computes conservative multiplier k_conservative so predicted r_safe >= all swept points.
 */
function fitStandoffPowerLaw(
  th: ScreeningThreshold,
  rows: StandoffScenarioRow[]
): FittedStandoffLaw {
  const validPts = rows
    .map((r) => ({ q: r.hrrMW, dist: r.standoffCenterM[th.id] }))
    .filter((p) => p.dist > 0.5 && p.dist < 64.5);

  if (validPts.length < 3) {
    return {
      thresholdId: th.id,
      thresholdLabel: th.shortLabel,
      astThresholdC: th.astThresholdC,
      kNominal: 0,
      kConservative: 0,
      exponentAlpha: 0,
      rSquared: 0,
      maxAbsErrorM: 0,
      valid: false,
    };
  }

  const n = validPts.length;
  let sumX = 0;
  let sumY = 0;
  for (const p of validPts) {
    sumX += Math.log(p.q);
    sumY += Math.log(p.dist);
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let covXY = 0;
  let varX = 0;
  for (const p of validPts) {
    const dx = Math.log(p.q) - meanX;
    const dy = Math.log(p.dist) - meanY;
    covXY += dx * dy;
    varX += dx * dx;
  }

  const alpha = varX > 1e-8 ? covXY / varX : 0.45;
  const kNominal = Math.exp(meanY - alpha * meanX);

  // Goodness of fit in linear meters + conservative envelope multiplier
  const meanDist = validPts.reduce((acc, p) => acc + p.dist, 0) / n;
  let ssRes = 0;
  let ssTot = 0;
  let maxErr = 0;
  let maxRatio = 1.0;

  for (const p of validPts) {
    const pred = kNominal * Math.pow(p.q, alpha);
    const err = Math.abs(p.dist - pred);
    ssRes += err * err;
    ssTot += (p.dist - meanDist) ** 2;
    if (err > maxErr) maxErr = err;
    if (pred > 0.1 && p.dist / pred > maxRatio) {
      maxRatio = p.dist / pred;
    }
  }

  const rSquared = ssTot > 1e-6 ? Math.max(0, 1 - ssRes / ssTot) : 1;
  const kConservative = kNominal * Math.max(1.02, maxRatio * 1.02);

  return {
    thresholdId: th.id,
    thresholdLabel: th.shortLabel,
    astThresholdC: th.astThresholdC,
    kNominal,
    kConservative,
    exponentAlpha: alpha,
    rSquared,
    maxAbsErrorM: maxErr,
    valid: true,
  };
}

/**
 * Fits universal normalized AST decay curve:
 *   DeltaT_AST(r/L_f) = DeltaT_max / (1 + a * (r / L_f)^b)
 * across all swept fire sizes using a fast 2-stage coarse + refined grid search.
 */
function fitMasterDecayEquation(
  masterCurves: MasterCurveSeries[],
  ambientTempC: number
): FittedMasterDecayEquation {
  const pts: Array<{ u: number; dT: number }> = [];
  let maxDT = 100;

  for (const series of masterCurves) {
    for (const p of series.points) {
      const dT = Math.max(0, p.astC - ambientTempC);
      if (dT > maxDT) maxDT = dT;
      if (p.rOverLf <= 3.5) {
        pts.push({ u: p.rOverLf, dT });
      }
    }
  }

  if (pts.length < 5) {
    return {
      deltaTMaxC: maxDT,
      paramA: 1.0,
      paramB: 2.0,
      rSquared: 0,
      rmseC: 0,
      upperMarginC: 0,
    };
  }

  let bestA = 1.2;
  let bestB = 2.0;
  let bestSse = Infinity;

  const evalSse = (a: number, b: number) => {
    let sse = 0;
    for (let i = 0; i < pts.length; i++) {
      const pred = maxDT / (1 + a * Math.pow(pts[i].u, b));
      const diff = pts[i].dT - pred;
      sse += diff * diff;
    }
    return sse;
  };

  // Coarse grid search
  for (let a = 0.25; a <= 6.0; a += 0.25) {
    for (let b = 1.2; b <= 3.6; b += 0.15) {
      const sse = evalSse(a, b);
      if (sse < bestSse) {
        bestSse = sse;
        bestA = a;
        bestB = b;
      }
    }
  }

  // Local refinement
  const a0 = bestA;
  const b0 = bestB;
  for (let a = Math.max(0.1, a0 - 0.3); a <= a0 + 0.3; a += 0.04) {
    for (let b = Math.max(0.8, b0 - 0.2); b <= b0 + 0.2; b += 0.03) {
      const sse = evalSse(a, b);
      if (sse < bestSse) {
        bestSse = sse;
        bestA = a;
        bestB = b;
      }
    }
  }

  const meanDT = pts.reduce((acc, p) => acc + p.dT, 0) / pts.length;
  let ssTot = 0;
  const posResiduals: number[] = [];
  for (const p of pts) {
    const pred = maxDT / (1 + bestA * Math.pow(p.u, bestB));
    ssTot += (p.dT - meanDT) ** 2;
    posResiduals.push(Math.max(0, p.dT - pred));
  }
  posResiduals.sort((a, b) => a - b);

  const rmseC = Math.sqrt(bestSse / pts.length);
  const rSquared = ssTot > 1e-6 ? Math.max(0, 1 - bestSse / ssTot) : 1;
  const upperMarginC = quantileSorted(posResiduals, 0.95);

  return {
    deltaTMaxC: maxDT,
    paramA: bestA,
    paramB: bestB,
    rSquared,
    rmseC,
    upperMarginC,
  };
}

/**
 * Runs the complete parametric Design & Screening sweep for a selected fuel, elevation, and basis.
 */
export function runDesignScreeningSweep(
  fuelId: FuelTypeId,
  zEvalM: number,
  basis: ScreeningBasis,
  windParams: WindParams,
  fireParams: FireParams,
  seed: number
): DesignScreeningOutput {
  const windSamples =
    basis === 'tier1' ? [] : buildScreeningWindSamples(windParams, seed, 28);

  const masterHrrs = new Set([20, 50, 100, 150]);
  const masterCurves: MasterCurveSeries[] = [];

  const scenarioRows: StandoffScenarioRow[] = SWEEP_HRR_MW.map((hrrMW) => {
    const res = computeStandoffRow(
      hrrMW,
      fuelId,
      zEvalM,
      basis,
      windParams,
      fireParams,
      windSamples
    );
    if (masterHrrs.has(hrrMW)) {
      masterCurves.push({
        hrrMW,
        flameHeightM: res.flameHeightM,
        points: res.radialProfile
          .map((p) => ({
            rOverLf: p.rM / Math.max(1, res.flameHeightM),
            rM: p.rM,
            astC: p.astC,
          }))
          .filter((p) => p.rOverLf <= 4.0),
      });
    }
    return {
      hrrMW,
      diameterM: res.diameterM,
      flameHeightM: res.flameHeightM,
      peakAstAtOriginC: res.peakAstAtOriginC,
      standoffCenterM: res.standoffCenterM,
      standoffEdgeM: res.standoffEdgeM,
    };
  });

  // Cross-fuel comparison at active fire size
  const fuelComparisonRows: FuelComparisonRow[] = FUEL_SPECS.map((fuel) => {
    const res = computeStandoffRow(
      fireParams.hrrMW,
      fuel.id,
      zEvalM,
      basis,
      windParams,
      fireParams,
      windSamples
    );
    return {
      fuelId: fuel.id,
      fuelName: fuel.name,
      shortName: fuel.shortName,
      heatFluxMWm2: fuel.heatFluxMWm2,
      diameterM: res.diameterM,
      flameHeightM: res.flameHeightM,
      peakAstAtOriginC: res.peakAstAtOriginC,
      standoffCenterM: res.standoffCenterM,
      standoffEdgeM: res.standoffEdgeM,
    };
  });

  const fittedStandoffLaws = SCREENING_THRESHOLDS.map((th) =>
    fitStandoffPowerLaw(th, scenarioRows)
  );
  const fittedMasterEquation = fitMasterDecayEquation(
    masterCurves,
    windParams.ambientTempC
  );

  return {
    fuelId,
    zEvalM,
    basis,
    scenarioRows,
    fuelComparisonRows,
    masterCurves,
    fittedStandoffLaws,
    fittedMasterEquation,
  };
}

/**
 * Exports the full parametric stand-off design matrix & fitted screening laws to CSV.
 */
export function buildDesignScreeningCsv(output: DesignScreeningOutput): string {
  const thHeaders = SCREENING_THRESHOLDS.map(
    (t) => `r_safe_${t.id}_${t.astThresholdC}C_m`
  );
  const lines: string[] = [
    `# PyroWind AST Design & Screening Export | Fuel=${output.fuelId} | z_eval=${output.zEvalM.toFixed(1)}m | Basis=${output.basis}`,
    ['hrr_MW', 'diameter_m', 'flame_height_m', 'peak_ast_C', ...thHeaders].join(','),
  ];

  for (const row of output.scenarioRows) {
    lines.push(
      [
        row.hrrMW,
        row.diameterM.toFixed(2),
        row.flameHeightM.toFixed(2),
        row.peakAstAtOriginC.toFixed(1),
        ...SCREENING_THRESHOLDS.map((t) => row.standoffCenterM[t.id].toFixed(1)),
      ].join(',')
    );
  }

  lines.push('');
  lines.push('# Simplified Fitted Screening Equations: r_safe(m) = k * Q(MW)^alpha');
  lines.push('threshold_id,ast_C,k_nominal,k_conservative,alpha,r_squared,max_abs_error_m');
  for (const law of output.fittedStandoffLaws) {
    if (!law.valid) continue;
    lines.push(
      `${law.thresholdId},${law.astThresholdC},${law.kNominal.toFixed(3)},${law.kConservative.toFixed(3)},${law.exponentAlpha.toFixed(3)},${law.rSquared.toFixed(4)},${law.maxAbsErrorM.toFixed(2)}`
    );
  }

  return lines.join('\n');
}
