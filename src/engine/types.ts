export type TierMode = 'all' | 'tier1' | 'tier2' | 'tier3' | 'tier4';

export type NavTab = 'simulator' | 'map' | 'screening' | 'archetypes' | 'math' | 'assumptions';

export type SpatialViewMode = '3d' | 'split' | 'plan' | 'elevation';

export type FuelTypeId = 'gasoline' | 'diesel' | 'jeta' | 'lng' | 'hgv-cargo';

export interface FuelSpec {
  id: FuelTypeId;
  name: string;
  shortName: string;
  heatFluxMWm2: number; // Pool burning-rate heat flux q''_pool (MW/m^2)
  massLossRateKgM2s: number; // m''_inf (kg/(m^2 s))
  heatOfCombustionMJkg: number; // Delta H_c (MJ/kg)
  radiativeFraction: number; // chi_r
  flameCoreDeltaTK: number; // Peak continuous flame temperature rise above ambient (K)
  kBeta: number; // Extinction-beam length product (m^-1)
  smokeBlockageFactor: number; // High-D soot attenuation factor (0 = clean, 0.25 = heavy diesel soot)
  notes: string;
}

export interface LocationPreset {
  id: string;
  name: string;
  region: string;
  latitude: number;
  longitude: number;
  deckHeightM: number;
  roughnessZ0: number;
  meanWind10m: number;
  turbulenceIntensity: number;
  prevailingDirDeg: number;
  dirMeanderStdDeg: number;
  ambientTempC: number;
  description: string;
}

export interface WindParams {
  locationId: string;
  locationLabel: string;
  latitude: number;
  longitude: number;
  meanWind10m: number; // Reference 10m mean wind speed (m/s)
  maxEnvelopeWind: number; // Upper wind speed cap for Tier 1 search (m/s)
  turbulenceIntensity: number; // Longitudinal I_u (0.05 - 0.35)
  prevailingDirDeg: number; // Wind blowing TOWARD azimuth in degrees (0 = +X East, 90 = +Y North)
  dirMeanderStdDeg: number; // Standard deviation of directional meander in Tier 3 (deg)
  meanderTimeScaleSec: number; // Correlation timescale of slow wind shifts (s)
  deckHeightM: number; // Elevation above water/ground for log-law profile (m)
  roughnessZ0: number; // Surface roughness length z0 (m)
  ambientTempC: number; // Ambient air temperature (°C)
}

export type FirePosition = 'on-deck' | 'under-deck';

export interface FireParams {
  presetId: string;
  firePosition: FirePosition; // 'on-deck' = fire burning on bridge roadway; 'under-deck' = fire below bridge soffit
  fireOffsetYM: number; // Lateral fire center position across bridge width (m, 0 = centerline, +/-2.8 = lanes, +/-4.2 = shoulders)
  fuelTypeId: FuelTypeId;
  hrrMW: number; // Peak Heat Release Rate (MW)
  diameterM: number; // Equivalent pool / fire diameter D (m) — derived from fuel + HRR unless overridden
  overrideDiameter: boolean; // False = auto-derive D from fuel type & HRR
  durationMin: number; // Total fire duration including decay (minutes)
  growthTimeMin: number; // t-squared ramp-up time (minutes)
  decayStartFrac: number; // Fraction of duration when decay begins (0.55 - 1.0)
  radiativeFraction: number; // chi_r
  deckClearanceM: number; // Under-deck: soffit height above fire; On-deck: overhead truss / portal height above roadway (m)
  enableSoffitCeilingJet: boolean; // Optional Alpert/Hasemi soffit radial hot-layer spreading (under-deck only)
}

export interface ProbeLocation {
  x: number; // meters from fire center
  y: number; // meters from fire center
  z: number; // meters above fire base
}

export interface SteelArchetype {
  id: 'truss' | 'igirder' | 'boxgirder';
  code: string;
  name: string;
  shortName: string;
  sectionFactor: number; // A_m / V in m^-1
  equivThicknessMm: number; // 1000 / (A_m/V)
  typicalMember: string;
  exampleSection: string;
  emissivity: number; // Surface emissivity eps_m
  steelDensity: number; // kg/m^3
  description: string;
}

export interface WindTimeStep {
  tSec: number;
  speedMs: number;
  dirDeg: number; // Direction plume blows TOWARD (deg)
  gustFactor: number;
}

export interface PlumeInstantState {
  hrrMW: number;
  flameHeightM: number;
  uStar: number;
  tiltDeg: number;
  dirRad: number;
  gasTempC: number;
  incidentFluxKwM2: number;
  hcUsedWm2K: number;
  astC: number;
  astAnalyticalResidualC: number;
}

export interface Tier1Result {
  peakAstC: number;
  optimalWindMs: number;
  optimalDirDeg: number;
  optimalTiltDeg: number;
  gasTempC: number;
  incidentFluxKwM2: number;
  astSeriesC: number[];
  steelSeriesByArchetype: Record<string, number[]>;
  semiClosedSteelByArchetype: Record<string, number[]>;
  peakSteelByArchetype: Record<string, number>;
  semiClosedPeakByArchetype: Record<string, number>;
}

export interface EnsembleStatsSeries {
  mean: number[];
  p50: number[];
  p90: number[];
  p95: number[];
  max: number[];
  min: number[];
  sampleRealization: number[];
}

export interface TierEnsembleResult {
  tier: 'tier2' | 'tier3' | 'tier4';
  astStats: EnsembleStatsSeries;
  peakAstMeanC: number;
  peakAstP50C: number;
  peakAstP95C: number;
  peakAstMaxC: number;
  timeAveragedAstMeanC: number;
  meanHcWm2K: number;
  steelStatsByArchetype: Record<string, EnsembleStatsSeries>;
  peakSteelP50ByArchetype: Record<string, number>;
  peakSteelP95ByArchetype: Record<string, number>;
  peakSteelMaxByArchetype: Record<string, number>;
  finalSteelP50ByArchetype: Record<string, number>;
  sampleWind: WindTimeStep[];
  samplePlume: PlumeInstantState[];
}

export interface RadialSweepPoint {
  radiusM: number;
  tier1AstC: number;
  tier2AstP95C: number;
  tier3AstP95C: number;
  tier4AstP95C: number;
  tier3AstP50C: number;
  tier1SteelC: Record<string, number>;
  tier2SteelP95C: Record<string, number>;
  tier3SteelP95C: Record<string, number>;
  tier4SteelP95C: Record<string, number>;
}

export interface DimensionlessCurvePoint {
  tau: number; // t / tau_s
  thetaTier1: number; // (T_s - T_inf) / (T_AST,T1 - T_inf)
  thetaTier3P95: number;
  thetaTier4P95: number;
}

export interface ReductionFitSummary {
  archetypeId: string;
  tier2P95Ratio: number; // dT_steel(T2 P95) / dT_steel(T1)
  tier3P95Ratio: number; // dT_steel(T3 P95) / dT_steel(T1)
  tier4P95Ratio: number; // dT_steel(T4 P95) / dT_steel(T1)
  tier4CoolingDeltaC: number; // Peak steel reduction from Tier 3 P95 to Tier 4 P95 (°C)
  tier3P50Ratio: number; // dT_steel(T3 P50) / dT_steel(T1)
  semiClosedRmseC: number; // RMSE between semi-closed linearized and RK4 Eurocode 3 on Tier 1
  semiClosedMaxErrC: number;
  tauThermalMin: number; // Effective thermal time constant at peak AST
  piFire: number; // Dimensionless fire duration t_fire / tau_s
  piWind: number; // Dimensionless wind meander ratio tau_meander / tau_s
  radiationNumberNr: number; // eps * sigma * T_mid^3 / h_c
  dimensionlessCurve: DimensionlessCurvePoint[];
}

export interface FullSimulationOutput {
  timesSec: number[];
  deckMeanWindMs: number;
  tier1: Tier1Result;
  tier2: TierEnsembleResult;
  tier3: TierEnsembleResult;
  tier4: TierEnsembleResult;
  radialSweep: RadialSweepPoint[];
  reductionFits: ReductionFitSummary[];
  ensembleCount: number;
  seed: number;
  computedAtMs: number;
}

export interface AssumptionItem {
  id: string;
  category: 'Wind Model' | 'Fire Plume & AST' | 'Thermal Response' | 'Deferred Scope';
  title: string;
  status: 'Active' | 'Deferred';
  bias: 'Conservative' | 'Neutral' | 'Non-Conservative' | 'Context-Dependent';
  formulaOrValue: string;
  rationale: string;
  revisitPlan: string;
}

export interface BridgeElementFinding {
  element: string;
  material: 'Steel' | 'Concrete' | 'Composite' | 'Asphalt' | 'Cable/Polymer' | 'Other';
  fireVulnerability: 'Critical' | 'High' | 'Moderate' | 'Low';
  screeningThresholdC: number;
  estimatedDistanceM: number;
  visualEvidence: string;
}

export interface BridgeInspectionResult {
  bridgeType: string;
  viewPerspective: 'on-deck' | 'under-deck' | 'approach' | 'side-elevation' | 'non-bridge';
  recommendedArchetype: 'truss' | 'igirder' | 'boxgirder';
  recommendedFirePosition: FirePosition;
  estimatedLanes: number;
  estimatedDeckWidthM: number;
  estimatedClearanceM: number;
  estimatedDeckElevationM: number;
  estimatedRoughnessZ0: number;
  hasOverheadStructure: boolean;
  confidence: 'High' | 'Medium' | 'Low';
  fireRiskSummary: string;
  detectedElements: BridgeElementFinding[];
  capturedImages: Array<{
    label: string;
    dataUrl: string;
    heading: number;
    pitch: number;
    fov: number;
  }>;
  analyzedAtIso: string;
  inspectedLat: number;
  inspectedLng: number;
  inspectedName: string;
}
