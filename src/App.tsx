import { useEffect, useMemo, useState } from 'react';
import { ArchetypesView } from './components/ArchetypesView';
import { AssumptionsView } from './components/AssumptionsView';
import { BridgeMapStreetView } from './components/BridgeMapStreetView';
import { ControlSidebar } from './components/ControlSidebar';
import { DesignScreeningView } from './components/DesignScreeningView';
import { MathBasisView } from './components/MathBasisView';
import { Plume3DViewport } from './components/Plume3DViewport';
import { SpatialCanvas } from './components/SpatialCanvas';
import { TimeSeriesCharts } from './components/TimeSeriesCharts';
import { buildFullGridTimeHistoryCsv } from './engine/grid3dModel';
import { runFullSimulation } from './engine/plumeAstModel';
import { FIRE_PRESETS, LOCATION_PRESETS, STEEL_ARCHETYPES } from './engine/presets';
import type {
  BridgeInspectionResult,
  FireParams,
  NavTab,
  ProbeLocation,
  SpatialViewMode,
  TierMode,
  WindParams,
} from './engine/types';

export default function App() {
  const defaultLoc = LOCATION_PRESETS[0];
  const defaultFire = FIRE_PRESETS[0];

  const [activeTab, setActiveTab] = useState<NavTab>('simulator');
  const [tierMode, setTierMode] = useState<TierMode>('all');
  const [viewMode, setViewMode] = useState<SpatialViewMode>('3d');
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showDeckGuide, setShowDeckGuide] = useState(true);

  const [windParams, setWindParams] = useState<WindParams>({
    locationId: defaultLoc.id,
    locationLabel: defaultLoc.name,
    latitude: defaultLoc.latitude,
    longitude: defaultLoc.longitude,
    meanWind10m: defaultLoc.meanWind10m,
    maxEnvelopeWind: 15,
    turbulenceIntensity: defaultLoc.turbulenceIntensity,
    prevailingDirDeg: defaultLoc.prevailingDirDeg,
    dirMeanderStdDeg: defaultLoc.dirMeanderStdDeg,
    meanderTimeScaleSec: 240,
    deckHeightM: defaultLoc.deckHeightM,
    roughnessZ0: defaultLoc.roughnessZ0,
    ambientTempC: defaultLoc.ambientTempC,
  });

  const [fireParams, setFireParams] = useState<FireParams>({
    presetId: defaultFire.id,
    ...defaultFire.params,
  });

  const [probe, setProbe] = useState<ProbeLocation>({
    x: 4.5,
    y: 2.0,
    z: 6.0,
  });

  const [ensembleCount, setEnsembleCount] = useState<number>(30);
  const [seed, setSeed] = useState<number>(2026041);
  const [playheadIdx, setPlayheadIdx] = useState<number>(22);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [bridgeInspection, setBridgeInspection] = useState<BridgeInspectionResult | null>(null);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState<boolean>(false);

  useEffect(() => {
    const onQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  const handleApplyBridgeToSimulator = ({
    windPatch,
    firePatch,
    probePatch,
    switchToSimulator,
  }: {
    windPatch: Partial<WindParams>;
    firePatch: Partial<FireParams>;
    probePatch?: Partial<ProbeLocation>;
    switchToSimulator: boolean;
  }) => {
    if (Object.keys(windPatch).length > 0) {
      setWindParams((prev) => ({ ...prev, ...windPatch }));
    }
    if (Object.keys(firePatch).length > 0) {
      setFireParams((prev) => ({ ...prev, ...firePatch }));
    }
    if (probePatch && Object.keys(probePatch).length > 0) {
      setProbe((prev) => ({ ...prev, ...probePatch }));
    }
    if (switchToSimulator) {
      setActiveTab('simulator');
    }
  };

  const simulation = useMemo(
    () => runFullSimulation(windParams, fireParams, probe, ensembleCount, seed),
    [windParams, fireParams, probe, ensembleCount, seed]
  );

  // Real-time playback animation loop (respecting prefers-reduced-motion)
  useEffect(() => {
    if (!isPlaying || activeTab !== 'simulator') return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    const timer = window.setInterval(() => {
      setPlayheadIdx((prev) => (prev + 1) % simulation.timesSec.length);
    }, 180);

    return () => window.clearInterval(timer);
  }, [isPlaying, activeTab, simulation.timesSec.length]);

  const handleExportCsv = () => {
    const header = [
      'time_min',
      'tier3_sample_wind_ms',
      'tier3_sample_dir_deg',
      'tier1_ast_C',
      'tier2_ast_p50_C',
      'tier2_ast_p95_C',
      'tier3_ast_p50_C',
      'tier3_ast_p95_C',
      'tier4_ast_p50_C',
      'tier4_ast_p95_C',
      'tier1_truss_steel_C',
      'tier3_truss_p95_steel_C',
      'tier4_truss_p95_steel_C',
      'tier1_igirder_steel_C',
      'tier3_igirder_p95_steel_C',
      'tier4_igirder_p95_steel_C',
      'tier1_boxgirder_steel_C',
      'tier3_boxgirder_p95_steel_C',
      'tier4_boxgirder_p95_steel_C',
    ];

    const rows = simulation.timesSec.map((t, i) => [
      (t / 60).toFixed(2),
      (simulation.tier3.sampleWind[i]?.speedMs ?? 0).toFixed(2),
      (simulation.tier3.sampleWind[i]?.dirDeg ?? 0).toFixed(1),
      (simulation.tier1.astSeriesC[i] ?? 0).toFixed(2),
      (simulation.tier2.astStats.p50[i] ?? 0).toFixed(2),
      (simulation.tier2.astStats.p95[i] ?? 0).toFixed(2),
      (simulation.tier3.astStats.p50[i] ?? 0).toFixed(2),
      (simulation.tier3.astStats.p95[i] ?? 0).toFixed(2),
      (simulation.tier4.astStats.p50[i] ?? 0).toFixed(2),
      (simulation.tier4.astStats.p95[i] ?? 0).toFixed(2),
      (simulation.tier1.steelSeriesByArchetype.truss[i] ?? 0).toFixed(2),
      (simulation.tier3.steelStatsByArchetype.truss.p95[i] ?? 0).toFixed(2),
      (simulation.tier4.steelStatsByArchetype.truss.p95[i] ?? 0).toFixed(2),
      (simulation.tier1.steelSeriesByArchetype.igirder[i] ?? 0).toFixed(2),
      (simulation.tier3.steelStatsByArchetype.igirder.p95[i] ?? 0).toFixed(2),
      (simulation.tier4.steelStatsByArchetype.igirder.p95[i] ?? 0).toFixed(2),
      (simulation.tier1.steelSeriesByArchetype.boxgirder[i] ?? 0).toFixed(2),
      (simulation.tier3.steelStatsByArchetype.boxgirder.p95[i] ?? 0).toFixed(2),
      (simulation.tier4.steelStatsByArchetype.boxgirder.p95[i] ?? 0).toFixed(2),
    ]);

    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `pyrowind-ast-${windParams.locationId}-r${Math.hypot(probe.x, probe.y - fireParams.fireOffsetYM).toFixed(0)}m.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleExportGridCsv = () => {
    const windForGrid =
      tierMode === 'tier2'
        ? simulation.tier2.sampleWind
        : tierMode === 'tier4'
          ? simulation.tier4.sampleWind
          : simulation.tier3.sampleWind;
    const csv = buildFullGridTimeHistoryCsv(
      windParams,
      fireParams,
      tierMode,
      simulation.timesSec,
      windForGrid
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `pyrowind-3d-grid-${fireParams.fuelTypeId}-${fireParams.hrrMW}MW-${tierMode}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const igirderFit = simulation.reductionFits.find((f) => f.archetypeId === 'igirder');

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {gmpQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-8 border-b border-slate-200 bg-white px-6">
        <a
          href="#simulator"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('simulator');
          }}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          PyroWind AST
        </a>

        <nav className="flex items-center gap-6 overflow-x-auto text-sm font-medium">
          {(
            [
              { id: 'simulator', label: 'Simulator' },
              { id: 'map', label: 'Map & Street View' },
              { id: 'screening', label: 'Design & Screening' },
              { id: 'archetypes', label: 'Archetypes & Envelopes' },
              { id: 'math', label: 'Mathematical Basis' },
              { id: 'assumptions', label: 'Assumptions' },
            ] as Array<{ id: NavTab; label: string }>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`border-b-2 py-4 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'border-blue-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            Export CSV
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      {activeTab === 'simulator' && (
        <div className="flex flex-1 flex-col lg:flex-row">
          <ControlSidebar
            windParams={windParams}
            onWindParamsChange={setWindParams}
            fireParams={fireParams}
            onFireParamsChange={setFireParams}
            probe={probe}
            onProbeChange={setProbe}
            ensembleCount={ensembleCount}
            onEnsembleCountChange={setEnsembleCount}
            isPlaying={isPlaying}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            onReseed={() => setSeed((s) => s + 137)}
            deckMeanWindMs={simulation.deckMeanWindMs}
            onOpenMapTab={() => setActiveTab('map')}
          />

          <main className="flex-1 space-y-4 overflow-x-hidden p-4 lg:p-5">
            {bridgeInspection && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-3.5 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-800">
                  <span className="font-semibold text-slate-900">
                    Street View Profile: {bridgeInspection.bridgeType}
                  </span>
                  <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                    {bridgeInspection.estimatedLanes} lanes · {bridgeInspection.estimatedDeckWidthM.toFixed(1)} m deck ·{' '}
                    {bridgeInspection.detectedElements.length} elements detected
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('map')}
                  className="font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap"
                >
                  Open Map & Street View →
                </button>
              </div>
            )}
            {/* Workspace Toolbar: Tier Focus & View Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1 rounded-md bg-slate-200/70 p-1">
                {(
                  [
                    { id: 'all', label: 'All Tiers' },
                    { id: 'tier1', label: 'Tier 1: Envelope' },
                    { id: 'tier2', label: 'Tier 2: Fixed Dir' },
                    { id: 'tier3', label: 'Tier 3: Speed + Dir' },
                    { id: 'tier4', label: 'Tier 4: + Wind Cooling' },
                  ] as Array<{ id: TierMode; label: string }>
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTierMode(t.id)}
                    className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      tierMode === t.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-1 rounded-md bg-slate-200/70 p-1">
                  {(
                    [
                      { id: '3d', label: '3D Contours' },
                      { id: 'split', label: '2D Split' },
                      { id: 'plan', label: 'Plan (X–Y)' },
                      { id: 'elevation', label: 'Elevation (X–Z)' },
                    ] as Array<{ id: SpatialViewMode; label: string }>
                  ).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setViewMode(v.id)}
                      className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        viewMode === v.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>

                {viewMode !== '3d' && (
                  <>
                    <label className="flex cursor-pointer items-center gap-1.5 text-slate-600">
                      <input
                        type="checkbox"
                        checked={showHeatmap}
                        onChange={(e) => setShowHeatmap(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      AST Field
                    </label>

                    <label className="flex cursor-pointer items-center gap-1.5 text-slate-600">
                      <input
                        type="checkbox"
                        checked={showDeckGuide}
                        onChange={(e) => setShowDeckGuide(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      Deck Guide
                    </label>
                  </>
                )}
              </div>
            </div>

            {/* Quantitative KPI Summary Row */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <div className="rounded-md border border-slate-200 bg-white px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Tier 1 Worst-Case AST
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold text-red-700 tabular-nums">
                  {simulation.tier1.peakAstC.toFixed(0)}
                  <span className="ml-1 text-xs font-normal text-slate-400">°C</span>
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                  U* = {simulation.tier1.optimalWindMs.toFixed(1)} m/s · φ* = {simulation.tier1.optimalDirDeg.toFixed(0)}°
                </div>
              </div>

              <div className="rounded-md border border-slate-200 bg-white px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Tier 2 / Tier 3 P95 AST
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
                  {simulation.tier2.peakAstP95C.toFixed(0)}
                  <span className="mx-1 text-sm font-normal text-slate-400">/</span>
                  <span className="text-cyan-700">{simulation.tier3.peakAstP95C.toFixed(0)}</span>
                  <span className="ml-1 text-xs font-normal text-slate-400">°C</span>
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                  T3 P50 {simulation.tier3.peakAstP50C.toFixed(0)}°C · Mean {simulation.tier3.timeAveragedAstMeanC.toFixed(0)}°C
                </div>
              </div>

              <div className="rounded-md border border-slate-200 bg-white px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Tier 4 Wind-Cooled P95 AST
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                  {simulation.tier4.peakAstP95C.toFixed(0)}
                  <span className="ml-1 text-xs font-normal text-slate-400">°C</span>
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                  Mean h_c {simulation.tier4.meanHcWm2K.toFixed(0)} W/m²K · P50 {simulation.tier4.peakAstP50C.toFixed(0)}°C
                </div>
              </div>

              <div className="rounded-md border border-slate-200 bg-white px-4 py-3">
                <div className="text-[11px] font-medium text-slate-500">
                  I-Girder Peak Steel (T4 / T1)
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                  {simulation.tier4.peakSteelP95ByArchetype.igirder.toFixed(0)}
                  <span className="mx-1 text-sm font-normal text-slate-400">/</span>
                  <span className="text-lg text-red-700">
                    {simulation.tier1.peakSteelByArchetype.igirder.toFixed(0)}
                  </span>
                  <span className="ml-1 text-xs font-normal text-slate-400">°C</span>
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                  Cooling Δ vs T3: {(igirderFit?.tier4CoolingDeltaC ?? 0) >= 0 ? '−' : '+'}
                  {Math.abs(igirderFit?.tier4CoolingDeltaC ?? 0).toFixed(0)}°C · T4/T1 {((igirderFit?.tier4P95Ratio ?? 0) * 100).toFixed(0)}%
                </div>
              </div>
            </div>

            {/* Interactive Spatial Plume & AST Viewport (3D Iso-Contours or 2D Slices) */}
            {viewMode === '3d' ? (
              <Plume3DViewport
                windParams={windParams}
                fireParams={fireParams}
                probe={probe}
                simulation={simulation}
                tierMode={tierMode}
                onTierModeChange={setTierMode}
                playheadIdx={playheadIdx}
                onExportGridCsv={handleExportGridCsv}
              />
            ) : (
              <SpatialCanvas
                windParams={windParams}
                fireParams={fireParams}
                probe={probe}
                onProbeChange={setProbe}
                simulation={simulation}
                tierMode={tierMode}
                viewMode={viewMode}
                playheadIdx={playheadIdx}
                showHeatmap={showHeatmap}
                showDeckGuide={showDeckGuide}
              />
            )}

            {/* Bottom Time-Series Charts */}
            <TimeSeriesCharts
              simulation={simulation}
              tierMode={tierMode}
              playheadIdx={playheadIdx}
              onScrubPlayhead={(idx) => {
                setIsPlaying(false);
                setPlayheadIdx(idx);
              }}
              ambientTempC={windParams.ambientTempC}
            />

            {/* Compact Archetype Snapshot Strip */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-slate-200 bg-white px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 font-mono tabular-nums">
                {STEEL_ARCHETYPES.map((arch) => (
                  <div key={arch.id} className="flex items-center gap-2">
                    <span className="font-sans font-semibold text-slate-900">{arch.shortName}</span>
                    <span className="text-slate-400">({arch.sectionFactor} m⁻¹)</span>
                    <span className="text-red-700">
                      T1 {simulation.tier1.peakSteelByArchetype[arch.id].toFixed(0)}°C
                    </span>
                    <span className="text-amber-700">
                      T2 {simulation.tier2.peakSteelP95ByArchetype[arch.id].toFixed(0)}°C
                    </span>
                    <span className="text-cyan-700">
                      T3 {simulation.tier3.peakSteelP95ByArchetype[arch.id].toFixed(0)}°C
                    </span>
                    <span className="text-emerald-700">
                      T4 {simulation.tier4.peakSteelP95ByArchetype[arch.id].toFixed(0)}°C
                    </span>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('archetypes')}
                className="font-medium text-blue-600 hover:text-blue-800 whitespace-nowrap"
              >
                Inspect full archetype curves →
              </button>
            </div>
          </main>
        </div>
      )}

      {activeTab === 'map' && (
        <main className="flex-1">
          <BridgeMapStreetView
            windParams={windParams}
            fireParams={fireParams}
            inspection={bridgeInspection}
            onInspectionChange={setBridgeInspection}
            onApplyBridgeToSimulator={handleApplyBridgeToSimulator}
          />
        </main>
      )}

      {activeTab === 'screening' && (
        <main className="flex-1">
          <DesignScreeningView
            windParams={windParams}
            fireParams={fireParams}
            probe={probe}
            simulation={simulation}
          />
        </main>
      )}

      {activeTab === 'archetypes' && (
        <main className="flex-1">
          <ArchetypesView simulation={simulation} windParams={windParams} probe={probe} />
        </main>
      )}

      {activeTab === 'math' && (
        <main className="flex-1">
          <MathBasisView
            simulation={simulation}
            windParams={windParams}
            fireParams={fireParams}
            probe={probe}
          />
        </main>
      )}

      {activeTab === 'assumptions' && (
        <main className="flex-1">
          <AssumptionsView />
        </main>
      )}
    </div>
  );
}
