import type {
  AssumptionItem,
  FireParams,
  FuelSpec,
  FuelTypeId,
  LocationPreset,
  SteelArchetype,
} from './types';

export const FUEL_SPECS: FuelSpec[] = [
  {
    id: 'gasoline',
    name: 'Gasoline Pool Spill',
    shortName: 'Gasoline',
    heatFluxMWm2: 2.25,
    massLossRateKgM2s: 0.055,
    heatOfCombustionMJkg: 43.7,
    radiativeFraction: 0.32,
    flameCoreDeltaTK: 1080,
    kBeta: 2.1,
    smokeBlockageFactor: 0.08,
    notes: 'High burning flux with bright luminous core; reaches >1050 °C AST inside continuous flame.',
  },
  {
    id: 'diesel',
    name: 'Diesel / Fuel Oil Pool',
    shortName: 'Diesel',
    heatFluxMWm2: 1.68,
    massLossRateKgM2s: 0.045,
    heatOfCombustionMJkg: 44.4,
    radiativeFraction: 0.27,
    flameCoreDeltaTK: 990,
    kBeta: 2.8,
    smokeBlockageFactor: 0.2,
    notes: 'Wider pool diameter per MW with heavier soot obscuration at large spill diameters (D > 5 m).',
  },
  {
    id: 'jeta',
    name: 'Jet-A / Kerosene Tanker',
    shortName: 'Jet-A',
    heatFluxMWm2: 1.92,
    massLossRateKgM2s: 0.05,
    heatOfCombustionMJkg: 43.2,
    radiativeFraction: 0.3,
    flameCoreDeltaTK: 1030,
    kBeta: 2.4,
    smokeBlockageFactor: 0.14,
    notes: 'Intermediate aviation/kerosene hydrocarbon pool fire profile.',
  },
  {
    id: 'lng',
    name: 'LNG / Liquefied Gas Spill',
    shortName: 'LNG',
    heatFluxMWm2: 3.8,
    massLossRateKgM2s: 0.082,
    heatOfCombustionMJkg: 50.0,
    radiativeFraction: 0.35,
    flameCoreDeltaTK: 1170,
    kBeta: 1.6,
    smokeBlockageFactor: 0.02,
    notes: 'Compact, clean, high-intensity flame with minimal smoke obscuration and high radiative output.',
  },
  {
    id: 'hgv-cargo',
    name: 'HGV / Mixed Vehicle Cargo',
    shortName: 'HGV Cargo',
    heatFluxMWm2: 1.15,
    massLossRateKgM2s: 0.036,
    heatOfCombustionMJkg: 32.0,
    radiativeFraction: 0.28,
    flameCoreDeltaTK: 950,
    kBeta: 1.8,
    smokeBlockageFactor: 0.15,
    notes: 'Broader burning footprint per MW representative of solid/mixed freight trailer fires.',
  },
];

export function getFuelSpec(id: FuelTypeId): FuelSpec {
  return FUEL_SPECS.find((f) => f.id === id) ?? FUEL_SPECS[0];
}

/**
 * Derives equivalent circular fire base diameter D (m) from HRR (MW) and fuel burning flux:
 *   D = sqrt(4 * Q / (pi * q''_pool))
 */
export function derivePoolDiameterM(hrrMW: number, fuelId: FuelTypeId): number {
  const fuel = getFuelSpec(fuelId);
  const areaM2 = Math.max(0.5, hrrMW) / Math.max(0.2, fuel.heatFluxMWm2);
  return Number(Math.sqrt((4 * areaM2) / Math.PI).toFixed(2));
}

export const LOCATION_PRESETS: LocationPreset[] = [
  {
    id: 'ottawa-macdonald-cartier',
    name: 'Ottawa — Macdonald-Cartier Bridge',
    region: 'Ottawa River Crossing, ON/QC',
    latitude: 45.4375,
    longitude: -75.7014,
    deckHeightM: 22,
    roughnessZ0: 0.03,
    meanWind10m: 5.4,
    turbulenceIntensity: 0.16,
    prevailingDirDeg: 25,
    dirMeanderStdDeg: 28,
    ambientTempC: 10,
    description:
      'Open river fetch across the Ottawa River between Ottawa and Gatineau; elevated steel girder superstructure exposed to channelled westerly/southwesterly flow.',
  },
  {
    id: 'ottawa-winter-portage',
    name: 'Ottawa — Portage Bridge (Winter Gusts)',
    region: 'Ottawa River, ON/QC',
    latitude: 45.4207,
    longitude: -75.7126,
    deckHeightM: 16,
    roughnessZ0: 0.05,
    meanWind10m: 7.2,
    turbulenceIntensity: 0.19,
    prevailingDirDeg: 35,
    dirMeanderStdDeg: 34,
    ambientTempC: -15,
    description:
      'Cold-weather winter scenario over ice-covered river channel; low ambient baseline (-15 °C) with stronger frontal gustiness.',
  },
  {
    id: 'ottawa-hwy417-overpass',
    name: 'Ottawa — Highway 417 Urban Overpass',
    region: 'Central Ottawa, ON',
    latitude: 45.4083,
    longitude: -75.6912,
    deckHeightM: 7.5,
    roughnessZ0: 0.45,
    meanWind10m: 3.6,
    turbulenceIntensity: 0.24,
    prevailingDirDeg: 15,
    dirMeanderStdDeg: 40,
    ambientTempC: 22,
    description:
      'Suburban/urban corridor with higher surface roughness, lower mean speed at girder elevation, and higher directional turbulence.',
  },
  {
    id: 'near-calm-baseline',
    name: 'Near-Calm Verification Baseline',
    region: 'Reference Condition',
    latitude: 45.4215,
    longitude: -75.6972,
    deckHeightM: 10,
    roughnessZ0: 0.1,
    meanWind10m: 0.4,
    turbulenceIntensity: 0.12,
    prevailingDirDeg: 0,
    dirMeanderStdDeg: 15,
    ambientTempC: 20,
    description:
      'Near-zero wind verification case showing how Tier 2 and Tier 3 converge closely toward the upright plume baseline directly above the fire.',
  },
  {
    id: 'coastal-high-wind',
    name: 'Halifax — MacKay Suspension Span',
    region: 'Halifax Harbour, NS',
    latitude: 44.6778,
    longitude: -63.6133,
    deckHeightM: 50,
    roughnessZ0: 0.01,
    meanWind10m: 9.0,
    turbulenceIntensity: 0.14,
    prevailingDirDeg: 45,
    dirMeanderStdDeg: 22,
    ambientTempC: 6,
    description:
      'High-elevation marine crossing with low water roughness (z0 = 0.01 m) and strong sustained wind profile aloft.',
  },
];

export const BRIDGE_LANE_OPTIONS: Array<{ id: string; label: string; shortLabel: string; offsetYM: number }> = [
  { id: 'north-shoulder', label: 'North Shoulder / Curb (+4.2 m)', shortLabel: 'N Shldr', offsetYM: 4.2 },
  { id: 'north-lane', label: 'Northbound Lane (+2.6 m)', shortLabel: 'N Lane', offsetYM: 2.6 },
  { id: 'centerline', label: 'Deck Centerline (0.0 m)', shortLabel: 'Center', offsetYM: 0.0 },
  { id: 'south-lane', label: 'Southbound Lane (−2.6 m)', shortLabel: 'S Lane', offsetYM: -2.6 },
  { id: 'south-shoulder', label: 'South Shoulder / Curb (−4.2 m)', shortLabel: 'S Shldr', offsetYM: -4.2 },
];

export const FIRE_PRESETS: Array<{ id: string; name: string; params: Omit<FireParams, 'presetId'> }> = [
  {
    id: 'diesel-tanker-50',
    name: 'Diesel Spill / Heavy Truck (50 MW)',
    params: {
      firePosition: 'on-deck',
      fireOffsetYM: 2.6,
      fuelTypeId: 'diesel',
      hrrMW: 50,
      diameterM: derivePoolDiameterM(50, 'diesel'),
      overrideDiameter: false,
      durationMin: 45,
      growthTimeMin: 3,
      decayStartFrac: 0.72,
      radiativeFraction: 0.27,
      deckClearanceM: 7.0,
      enableSoffitCeilingJet: false,
    },
  },
  {
    id: 'gasoline-tanker-100',
    name: 'Gasoline Tanker Pool Fire (100 MW)',
    params: {
      firePosition: 'on-deck',
      fireOffsetYM: 2.6,
      fuelTypeId: 'gasoline',
      hrrMW: 100,
      diameterM: derivePoolDiameterM(100, 'gasoline'),
      overrideDiameter: false,
      durationMin: 60,
      growthTimeMin: 2,
      decayStartFrac: 0.75,
      radiativeFraction: 0.32,
      deckClearanceM: 7.5,
      enableSoffitCeilingJet: false,
    },
  },
  {
    id: 'lng-spill-120',
    name: 'LNG Tanker Rupture (120 MW)',
    params: {
      firePosition: 'on-deck',
      fireOffsetYM: 0.0,
      fuelTypeId: 'lng',
      hrrMW: 120,
      diameterM: derivePoolDiameterM(120, 'lng'),
      overrideDiameter: false,
      durationMin: 40,
      growthTimeMin: 1.5,
      decayStartFrac: 0.7,
      radiativeFraction: 0.35,
      deckClearanceM: 8.0,
      enableSoffitCeilingJet: false,
    },
  },
  {
    id: 'hgv-truck-30',
    name: 'HGV Cargo Trailer (30 MW)',
    params: {
      firePosition: 'on-deck',
      fireOffsetYM: 2.6,
      fuelTypeId: 'hgv-cargo',
      hrrMW: 30,
      diameterM: derivePoolDiameterM(30, 'hgv-cargo'),
      overrideDiameter: false,
      durationMin: 45,
      growthTimeMin: 4,
      decayStartFrac: 0.72,
      radiativeFraction: 0.28,
      deckClearanceM: 6.5,
      enableSoffitCeilingJet: false,
    },
  },
];

export const STEEL_ARCHETYPES: SteelArchetype[] = [
  {
    id: 'truss',
    code: 'Archetype A',
    name: 'Light Truss & Bracing Member',
    shortName: 'Light Truss',
    sectionFactor: 180,
    equivThicknessMm: 5.6,
    typicalMember: 'Cross-frame angle, K-bracing, or light secondary diaphragm',
    exampleSection: 'L152x152x13 or W250x49 (4-sided exposure)',
    emissivity: 0.7,
    steelDensity: 7850,
    description:
      'Low thermal mass (Am/V = 180 m^-1). Tracks rapid AST swings closely, making it highly sensitive to wind-driven plume wandering in Tier 3.',
  },
  {
    id: 'igirder',
    code: 'Archetype B',
    name: 'Highway Steel Plate I-Girder',
    shortName: 'Plate I-Girder',
    sectionFactor: 95,
    equivThicknessMm: 10.5,
    typicalMember: 'Primary bridge steel I-girder web and bottom flange',
    exampleSection: 'Welded Plate Girder 1800x16 web / 500x32 flange (3-sided)',
    emissivity: 0.7,
    steelDensity: 7850,
    description:
      'Representative highway overpass girder (Am/V = 95 m^-1). Filters out 1–5 s gusts while responding noticeably to multi-minute wind shifts.',
  },
  {
    id: 'boxgirder',
    code: 'Archetype C',
    name: 'Heavy Box Girder / Pier Cap Plate',
    shortName: 'Heavy Box Girder',
    sectionFactor: 45,
    equivThicknessMm: 22.2,
    typicalMember: 'Thick-plate steel box girder bottom flange or heavy pier cap',
    exampleSection: '40–50 mm exposed bottom plate (1-sided / 3-sided heavy flange)',
    emissivity: 0.7,
    steelDensity: 7850,
    description:
      'High thermal inertia (Am/V = 45 m^-1). Strongly integrates fluctuating heat flux over time, widening the gap between Tier 1 peak AST and actual steel heating.',
  },
];

export const ASSUMPTIONS_REGISTER: AssumptionItem[] = [
  {
    id: 'asm-tier4-cooling',
    category: 'Thermal Response',
    title: 'Tier 4 Wind-Driven Forced Convective Cooling Active (h_c(U))',
    status: 'Active',
    bias: 'Neutral',
    formulaOrValue:
      'Tier 1–3: h_c = 25 W/(m²·K); Tier 4: h_c(U) = max(9 + 16·f_plume, 11.4·U^0.8 / L_char^0.2) W/(m²·K)',
    rationale:
      'In Tier 4, crosswind velocity U(t) governs forced convective heat transfer both in Wickström AST and in the Eurocode 3 steel energy balance. When the plume wanders off a girder or the fire decays, ambient wind actively cools the hot steel toward T∞ (especially significant in Ottawa winter conditions).',
    revisitPlan:
      'Phase 3: Calibrate local Nusselt/Reynolds correlations against bridge girder geometry (sheltered web pocket vs. exposed bottom flange).',
  },
  {
    id: 'asm-dimensionless',
    category: 'Thermal Response',
    title: 'Dimensionless Thermal-Inertia Master Formulation Active (Π_F, Π_W, N_R)',
    status: 'Active',
    bias: 'Neutral',
    formulaOrValue:
      'τ = t / τ_s;  Θ_s = (T_s − T∞)/(T_AST,T1 − T∞);  Π_F = t_fire/τ_s;  Π_W = τ_meander/τ_s;  N_R = ε·σ·T_mid³/h_c',
    rationale:
      'Normalizing time by each archetype’s effective thermal time constant τ_s reveals near-universal collapse for Tier 1 heating and isolates how wind-to-thermal-inertia ratio Π_W controls conservatism reductions in Tiers 3 & 4.',
    revisitPlan:
      'Phase 3: Add dimensionless spatial coordinates (r/D, z/D) and concrete Fourier/Biot conduction charts.',
  },
  {
    id: 'asm-lumped-steel',
    category: 'Thermal Response',
    title: 'Unprotected Lumped-Capacitance Steel (Uniform Section Temperature)',
    status: 'Active',
    bias: 'Neutral',
    formulaOrValue: 'Bi = h_eff · (V/Am) / k_s < 0.15; Eurocode 3 c_s(T_s), ε_m = 0.7, ρ_s = 7850 kg/m³',
    rationale:
      'Unprotected bridge steel has high thermal conductivity (k_s ≈ 30–54 W/m·K), so internal thermal gradients are minor compared to surface transfer resistance.',
    revisitPlan:
      'Phase 3: Add 1D through-thickness conduction (Fourier/Biot solver) for reinforced concrete piers and deck soffits.',
  },
  {
    id: 'asm-ast-quartic',
    category: 'Fire Plume & AST',
    title: 'Wickström Adiabatic Surface Temperature (Exact Depressed Quartic)',
    status: 'Active',
    bias: 'Neutral',
    formulaOrValue: 'ε·σ·T_AST⁴ + h_c(U)·T_AST = ε·q″_inc + h_c(U)·T_g (closed-form Ferrari solution)',
    rationale:
      'Combines incident radiative heat flux and local convective gas temperature into a single effective boundary temperature compatible with FEM solvers (Abaqus, OpenSees, SAFIR). In Tier 4, h_c(U) shifts the radiation-convection weighting dynamically with wind speed.',
    revisitPlan:
      'Validate Tier 4 AST history against FDS gas-phase and solid-phase bridge soffit benchmarks.',
  },
  {
    id: 'asm-substrate-independent-3d-stats',
    category: 'Fire Plume & AST',
    title: 'Substrate-Independent 3D Statistical AST Fields (Mean, μ+1σ, μ+2σ, P95)',
    status: 'Active',
    bias: 'Neutral',
    formulaOrValue:
      'AST(x,y,z) independent of ρ, c, k, Am/V (ε = 0.70, omnidirectional q″_inc);  μ + kσ ≤ T_AST,Tier1(r,z)',
    rationale:
      'Because AST represents an ideal zero-thermal-mass boundary temperature, a single 3D ensemble field applies equally to steel, concrete, cables, or fireproofed members in downstream FEM heat-transfer solvers. Parametric μ + kσ fields are capped at the Tier 1 physical envelope to prevent right-skewed plume-fringe overshoot; non-parametric P95 is provided alongside them.',
    revisitPlan:
      'Phase 3: Add directional surface-normal view factors (vertical web vs. horizontal soffit) and custom emissivity overrides.',
  },
  {
    id: 'asm-plume-tilt',
    category: 'Fire Plume & AST',
    title: 'On-Deck Open Plume vs. Under-Deck Soffit Ceiling-Jet (Heskestad–Thomas / Alpert)',
    status: 'Active',
    bias: 'Context-Dependent',
    formulaOrValue:
      'cos(θ) = min(1, (u*)^-0.5); On-deck: open-air plume from z = 0 roadway at U_deck; Under-deck: optional Alpert ceiling-jet at z_deck',
    rationale:
      'Supports both elevated on-deck roadway fires (exposing overhead steel trusses, portals, stay cables, and barriers under unobstructed crosswind U_deck) and under-deck fires with optional radial hot-gas ceiling-jet spreading beneath the bridge soffit.',
    revisitPlan:
      'Phase 3: Add deck-edge parapet wake recirculation for on-deck fires and girder-web channelized ceiling-jet trapping for under-deck fires.',
  },
  {
    id: 'asm-concrete-conduction',
    category: 'Deferred Scope',
    title: 'Concrete Pier & Deck 1D Thermal Conduction Deferred',
    status: 'Deferred',
    bias: 'Neutral',
    formulaOrValue: 'Steel lumped archetypes active; concrete Fo = αt/x² and Bi = h_eff·x/k_c pending',
    rationale:
      'Reinforced concrete bridge piers and prestressed girders have Biot number > 1 and require 1D/2D finite-difference conduction to predict rebar cover temperatures.',
    revisitPlan:
      'Phase 3: Add concrete pier/soffit rebar depth solver (e.g., 40 mm / 60 mm cover) driven by the same Tier 1–4 AST boundary conditions.',
  },
  {
    id: 'asm-wind-spectral',
    category: 'Wind Model',
    title: 'Log-Law Height Profile + Kaimal Spectral Turbulence + O-U Direction Meander',
    status: 'Active',
    bias: 'Neutral',
    formulaOrValue: 'U(z) = U_10 · ln(z/z₀)/ln(10/z₀); S_u(f) Kaimal spectrum; dφ = -(φ-φ₀)/τ_m dt + σ_φ√(2/τ_m) dW',
    rationale:
      'Captures boundary-layer exposure (e.g., open Ottawa River vs. urban Hwy 417), realistic gust spectral energy, and persistent mesoscale directional wandering.',
    revisitPlan:
      'Phase 3: Add spatial coherence across multi-girder spans and aerodynamic deck-edge speed-up / girder wake shielding.',
  },
  {
    id: 'asm-constant-hrr-wind',
    category: 'Deferred Scope',
    title: 'Wind-Independent Fire Heat Release Rate (Growth + Plateau + Linear Decay)',
    status: 'Deferred',
    bias: 'Non-Conservative',
    formulaOrValue: 'Q(t): t² growth -> steady plateau -> linear decay from decayStartFrac to end of fire',
    rationale:
      'Decouples wind aerodynamics from fuel burning rate so Tiers 1–4 share an identical fire energy source while enabling realistic post-peak cooling evaluation in Tier 4.',
    revisitPlan:
      'Phase 3: Optional hydrocarbon pool burning-rate enhancement under moderate crosswind (+10–30% HRR).',
  },
  {
    id: 'asm-tier1-conservative',
    category: 'Fire Plume & AST',
    title: 'Tier 1 Axisymmetric Worst-Case Envelope Across All Directions & Speeds',
    status: 'Active',
    bias: 'Conservative',
    formulaOrValue: 'T_AST,T1(r, z) = max_{φ ∈ [0,2π), U ∈ [0, U_max]} T_AST(r, z; U, φ)',
    rationale:
      'Establishes a strict upper-bound screening envelope assuming the worst steady wind alignment persists continuously throughout the entire fire duration.',
    revisitPlan:
      'Use Tier 1 strictly for fast screening; rely on Tier 2/Tier 3 P95 envelopes (and future Tier 4) to quantify realistic safety margins.',
  },
];
