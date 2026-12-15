import React, { useMemo, useState } from 'react';
import {
  buildDesignScreeningCsv,
  runDesignScreeningSweep,
  SCREENING_THRESHOLDS,
  type ScreeningBasis,
} from '../engine/designScreening';
import { FUEL_SPECS, getFuelSpec } from '../engine/presets';
import type {
  FireParams,
  FuelTypeId,
  FullSimulationOutput,
  ProbeLocation,
  WindParams,
} from '../engine/types';

interface DesignScreeningViewProps {
  windParams: WindParams;
  fireParams: FireParams;
  probe: ProbeLocation;
  simulation: FullSimulationOutput;
}

const BASIS_OPTIONS: Array<{ id: ScreeningBasis; label: string; desc: string }> = [
  { id: 'tier1', label: 'Tier 1 Envelope', desc: 'All-direction worst-case steady wind' },
  { id: 'tier3_p95', label: 'Tier 3 P95', desc: 'Site wind speed & meander (downwind axis)' },
  { id: 'tier4_p95', label: 'Tier 4 P95', desc: 'Tier 3 + wind forced convective cooling' },
];

const MASTER_SERIES_COLORS: Record<number, string> = {
  20: '#0284C7',
  50: '#EA580C',
  100: '#DC2626',
  150: '#7F1D1D',
};

export const DesignScreeningView: React.FC<DesignScreeningViewProps> = ({
  windParams,
  fireParams,
  probe,
  simulation,
}) => {
  const [selectedFuel, setSelectedFuel] = useState<FuelTypeId>(fireParams.fuelTypeId);
  const [zEvalM, setZEvalM] = useState<number>(1.5);
  const [basis, setBasis] = useState<ScreeningBasis>('tier1');
  const [distanceRef, setDistanceRef] = useState<'center' | 'edge'>('center');

  const sweep = useMemo(
    () =>
      runDesignScreeningSweep(
        selectedFuel,
        zEvalM,
        basis,
        windParams,
        fireParams,
        simulation.seed
      ),
    [selectedFuel, zEvalM, basis, windParams, fireParams, simulation.seed]
  );

  const activeFuelSpec = getFuelSpec(selectedFuel);
  const probePeakAstC =
    basis === 'tier1'
      ? simulation.tier1.peakAstC
      : basis === 'tier3_p95'
        ? simulation.tier3.peakAstP95C
        : simulation.tier4.peakAstP95C;

  const handleExportScreeningCsv = () => {
    const csv = buildDesignScreeningCsv(sweep);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pyrowind-screening-${selectedFuel}-z${zEvalM.toFixed(1)}m-${basis}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // --- SVG Chart 1: Safe Stand-Off Distance vs. Fire Size Q (MW) ---
  const chart1W = 620;
  const chart1H = 290;
  const pad1 = { left: 48, right: 18, top: 18, bottom: 38 };
  const plot1W = chart1W - pad1.left - pad1.right;
  const plot1H = chart1H - pad1.top - pad1.bottom;

  const maxDistChart1 = useMemo(() => {
    let m = 15;
    for (const row of sweep.scenarioRows) {
      const map = distanceRef === 'center' ? row.standoffCenterM : row.standoffEdgeM;
      for (const th of SCREENING_THRESHOLDS) {
        if (map[th.id] > m) m = map[th.id];
      }
    }
    return Math.ceil(m / 10) * 10;
  }, [sweep.scenarioRows, distanceRef]);

  const toX1 = (q: number) => pad1.left + ((q - 10) / (150 - 10)) * plot1W;
  const toY1 = (d: number) => pad1.top + ((maxDistChart1 - d) / Math.max(1, maxDistChart1)) * plot1H;

  // --- SVG Chart 2: Normalized Master AST Curve (r / L_f) ---
  const chart2W = 620;
  const chart2H = 290;
  const pad2 = { left: 50, right: 18, top: 18, bottom: 38 };
  const plot2W = chart2W - pad2.left - pad2.right;
  const plot2H = chart2H - pad2.top - pad2.bottom;
  const maxROverLf = 3.5;
  const maxAst2 = 1200;

  const toX2 = (u: number) => pad2.left + (Math.min(maxROverLf, u) / maxROverLf) * plot2W;
  const toY2 = (tC: number) => pad2.top + ((maxAst2 - Math.max(0, Math.min(maxAst2, tC))) / maxAst2) * plot2H;

  const fittedCurvePath = useMemo(() => {
    const eq = sweep.fittedMasterEquation;
    const pts: string[] = [];
    for (let i = 0; i <= 70; i++) {
      const u = (i / 70) * maxROverLf;
      const astC = windParams.ambientTempC + eq.deltaTMaxC / (1 + eq.paramA * Math.pow(u, eq.paramB));
      pts.push(`${i === 0 ? 'M' : 'L'}${toX2(u).toFixed(1)},${toY2(astC).toFixed(1)}`);
    }
    return pts.join(' ');
  }, [sweep.fittedMasterEquation, windParams.ambientTempC]);

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 p-4 lg:p-6">
      {/* Header & Controls Strip */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="max-w-2xl space-y-1">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900">
            Bridge Fire Screening & Design Values
          </h1>
          <p className="text-xs leading-relaxed text-slate-600">
            One-way conservative AST screening across fire sizes (10–150 MW) and fuel classes. Because a
            solid member cannot exceed its exposure AST, values below a threshold pass without detailed
            heat-transfer analysis; exceedances flag members for thermal-mass or duration verification.
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportScreeningCsv}
          className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
        >
          Export Screening Matrix CSV
        </button>
      </div>

      {/* Interactive Screening Filter Bar */}
      <div className="grid grid-cols-1 gap-4 rounded-md border border-slate-200 bg-white p-4 md:grid-cols-2 xl:grid-cols-4">
        {/* Fuel Selector */}
        <div className="space-y-1.5">
          <label htmlFor="screening-fuel" className="block text-[11px] font-medium text-slate-500">
            Fuel Class for Scenario Sweep
          </label>
          <select
            id="screening-fuel"
            value={selectedFuel}
            onChange={(e) => setSelectedFuel(e.target.value as FuelTypeId)}
            className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
          >
            {FUEL_SPECS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.heatFluxMWm2.toFixed(2)} MW/m²)
              </option>
            ))}
          </select>
        </div>

        {/* Evaluation Height z_eval */}
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between text-[11px]">
            <span className="font-medium text-slate-500">Screening Height z_eval</span>
            <span className="font-mono font-semibold text-slate-900 tabular-nums">
              {zEvalM.toFixed(1)} m
            </span>
          </div>
          <div className="flex items-center gap-1">
            {[
              { label: '1.5m People/Deck', val: 1.5 },
              { label: `Probe (${probe.z.toFixed(1)}m)`, val: probe.z },
              {
                label: `${fireParams.firePosition === 'on-deck' ? 'Truss' : 'Soffit'} (${fireParams.deckClearanceM.toFixed(1)}m)`,
                val: fireParams.deckClearanceM,
              },
            ].map((btn) => (
              <button
                key={btn.label}
                type="button"
                onClick={() => setZEvalM(btn.val)}
                className={`rounded border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  Math.abs(zEvalM - btn.val) < 0.05
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
          <input
            type="range"
            min={0.5}
            max={14}
            step={0.5}
            value={zEvalM}
            onChange={(e) => setZEvalM(parseFloat(e.target.value))}
            className="h-1.5 w-full cursor-pointer rounded-sm bg-slate-200"
          />
        </div>

        {/* Tier Basis */}
        <div className="space-y-1.5">
          <span className="block text-[11px] font-medium text-slate-500">Wind Envelope Basis</span>
          <div className="grid grid-cols-3 gap-1 rounded border border-slate-200 bg-slate-100 p-0.5">
            {BASIS_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setBasis(opt.id)}
                className={`rounded-xs px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  basis === opt.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-slate-500">
            {BASIS_OPTIONS.find((o) => o.id === basis)?.desc}
          </p>
        </div>

        {/* Distance Reference */}
        <div className="space-y-1.5">
          <span className="block text-[11px] font-medium text-slate-500">Stand-Off Reference</span>
          <div className="grid grid-cols-2 gap-1 rounded border border-slate-200 bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => setDistanceRef('center')}
              className={`rounded-xs px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                distanceRef === 'center'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              From Fire Center (r)
            </button>
            <button
              type="button"
              onClick={() => setDistanceRef('edge')}
              className={`rounded-xs px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                distanceRef === 'edge'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              From Pool Edge (r − D/2)
            </button>
          </div>
          <p className="font-mono text-[11px] text-slate-500 tabular-nums">
            Site: {windParams.locationLabel.split('—')[0].trim()} · U_deck {simulation.deckMeanWindMs.toFixed(1)} m/s
          </p>
        </div>
      </div>

      {/* Section 1: Practical AST Thresholds & Active Probe Screening Gate */}
      <section className="rounded-md border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              1. Practical AST Screening Thresholds & Active Probe Gate
            </h2>
            <p className="text-xs text-slate-500">
              Evaluated at current simulator probe ({probe.x.toFixed(1)}, {probe.y.toFixed(1)}, {probe.z.toFixed(1)}) m · Peak AST ={' '}
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {probePeakAstC.toFixed(0)} °C
              </span>{' '}
              ({BASIS_OPTIONS.find((o) => o.id === basis)?.label})
            </p>
          </div>
          <div className="font-mono text-xs text-slate-600 tabular-nums">
            Active Scenario: {getFuelSpec(fireParams.fuelTypeId).shortName} · {fireParams.hrrMW} MW ·{' '}
            {fireParams.firePosition === 'on-deck' ? 'On Bridge Deck' : 'Under Bridge Deck'}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Target / Asset</th>
                <th className="px-3 py-2.5">Category</th>
                <th className="px-3 py-2.5 font-mono">AST Gate</th>
                <th className="px-3 py-2.5 font-mono">Equiv. Flux</th>
                <th className="px-3 py-2.5">Engineering Screening Basis</th>
                <th className="px-4 py-2.5 text-right">Current Probe Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {SCREENING_THRESHOLDS.map((th) => {
                const passed = probePeakAstC < th.astThresholdC;
                const marginC = th.astThresholdC - probePeakAstC;
                return (
                  <tr key={th.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="inline-block h-2.5 w-2.5 shrink-0 rounded-xs"
                          style={{ backgroundColor: th.colorHex }}
                        />
                        {th.label}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-slate-500 whitespace-nowrap">{th.category}</td>
                    <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {th.astThresholdC} °C
                    </td>
                    <td className="px-3 py-2.5 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                      {th.fluxEquivKwM2}
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">
                      <span>{th.meaning}</span>
                      <span className="block text-[11px] text-slate-400">{th.durationNote}</span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      {passed ? (
                        <span className="font-semibold text-emerald-700">
                          PASS (+{marginC.toFixed(0)} °C)
                        </span>
                      ) : (
                        <span className="font-semibold text-red-700">
                          EXCEEDED (+{Math.abs(marginC).toFixed(0)} °C)
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 2: Safe Stand-Off Design Chart & Multi-HRR Scenario Matrix */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Stand-Off Chart */}
        <div className="rounded-md border border-slate-200 bg-white p-4 xl:col-span-6">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                2. Safe Stand-Off Distance vs. Fire Size ({activeFuelSpec.shortName})
              </h2>
              <p className="text-xs text-slate-500">
                Horizontal clearance ({distanceRef === 'center' ? 'from fire center' : 'clear from pool edge'}) at z ={' '}
                {zEvalM.toFixed(1)} m to stay below each AST threshold
              </p>
            </div>
          </div>

          <svg viewBox={`0 0 ${chart1W} ${chart1H}`} className="w-full overflow-visible">
            {/* Horizontal grid lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const val = frac * maxDistChart1;
              const y = toY1(val);
              return (
                <g key={frac}>
                  <line
                    x1={pad1.left}
                    y1={y}
                    x2={pad1.left + plot1W}
                    y2={y}
                    stroke="#E2E8F0"
                    strokeWidth={1}
                  />
                  <text
                    x={pad1.left - 8}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-slate-500 font-mono text-[10px]"
                  >
                    {val.toFixed(0)}m
                  </text>
                </g>
              );
            })}

            {/* Vertical grid lines for Q */}
            {[10, 30, 50, 75, 100, 125, 150].map((q) => {
              const x = toX1(q);
              return (
                <g key={q}>
                  <line
                    x1={x}
                    y1={pad1.top}
                    x2={x}
                    y2={pad1.top + plot1H}
                    stroke="#F1F5F9"
                    strokeWidth={1}
                  />
                  <text
                    x={x}
                    y={pad1.top + plot1H + 15}
                    textAnchor="middle"
                    className="fill-slate-500 font-mono text-[10px]"
                  >
                    {q}
                  </text>
                </g>
              );
            })}

            {/* Active fire HRR reference marker */}
            {fireParams.hrrMW >= 10 && fireParams.hrrMW <= 150 && (
              <g>
                <line
                  x1={toX1(fireParams.hrrMW)}
                  y1={pad1.top}
                  x2={toX1(fireParams.hrrMW)}
                  y2={pad1.top + plot1H}
                  stroke="#94A3B8"
                  strokeWidth={1}
                  strokeDasharray="4 3"
                />
                <text
                  x={toX1(fireParams.hrrMW) + 4}
                  y={pad1.top + 11}
                  className="fill-slate-600 font-mono text-[9px]"
                >
                  Active {fireParams.hrrMW} MW
                </text>
              </g>
            )}

            {/* Threshold Curves */}
            {SCREENING_THRESHOLDS.map((th) => {
              const dPath = sweep.scenarioRows
                .map((row, idx) => {
                  const val =
                    distanceRef === 'center'
                      ? row.standoffCenterM[th.id]
                      : row.standoffEdgeM[th.id];
                  return `${idx === 0 ? 'M' : 'L'}${toX1(row.hrrMW).toFixed(1)},${toY1(val).toFixed(1)}`;
                })
                .join(' ');
              return (
                <g key={th.id}>
                  <path
                    d={dPath}
                    fill="none"
                    stroke={th.colorHex}
                    strokeWidth={2}
                  />
                  {sweep.scenarioRows.map((row) => {
                    const val =
                      distanceRef === 'center'
                        ? row.standoffCenterM[th.id]
                        : row.standoffEdgeM[th.id];
                    return (
                      <circle
                        key={`${th.id}-${row.hrrMW}`}
                        cx={toX1(row.hrrMW)}
                        cy={toY1(val)}
                        r={2.5}
                        fill={th.colorHex}
                      />
                    );
                  })}
                </g>
              );
            })}

            {/* Axes border & titles */}
            <rect
              x={pad1.left}
              y={pad1.top}
              width={plot1W}
              height={plot1H}
              fill="none"
              stroke="#CBD5E1"
              strokeWidth={1}
            />
            <text
              x={pad1.left + plot1W / 2}
              y={chart1H - 4}
              textAnchor="middle"
              className="fill-slate-600 text-[11px] font-medium"
            >
              Peak Fire Heat Release Rate Q (MW)
            </text>
          </svg>

          {/* Compact Legend */}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
            {SCREENING_THRESHOLDS.map((th) => (
              <span key={th.id} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span
                  className="inline-block h-2 w-3 rounded-xs"
                  style={{ backgroundColor: th.colorHex }}
                />
                {th.shortLabel}
              </span>
            ))}
          </div>
        </div>

        {/* Multi-HRR Stand-Off Lookup Table */}
        <div className="rounded-md border border-slate-200 bg-white xl:col-span-6">
          <div className="border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Safe Stand-Off Lookup Table (m) — {activeFuelSpec.shortName}
            </h2>
            <p className="text-xs text-slate-500">
              Distances in meters ({distanceRef === 'center' ? 'from fire center' : 'clear from pool edge'}) at z ={' '}
              {zEvalM.toFixed(1)} m · {BASIS_OPTIONS.find((o) => o.id === basis)?.label}
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right font-mono text-xs tabular-nums">
              <thead className="border-b border-slate-200 bg-slate-50 font-sans text-[11px] font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-2 text-left">Q (MW)</th>
                  <th className="px-2 py-2">D (m)</th>
                  <th className="px-2 py-2">L_f (m)</th>
                  <th className="px-2 py-2 text-sky-700">80°C</th>
                  <th className="px-2 py-2 text-cyan-700">150°C</th>
                  <th className="px-2 py-2 text-emerald-700">200°C</th>
                  <th className="px-2 py-2 text-amber-700">280°C</th>
                  <th className="px-2 py-2 text-orange-700">380°C</th>
                  <th className="px-2 py-2 text-red-700">500°C</th>
                  <th className="px-3 py-2 text-red-900">600°C</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sweep.scenarioRows.map((row) => {
                  const map =
                    distanceRef === 'center' ? row.standoffCenterM : row.standoffEdgeM;
                  const isCurrent = row.hrrMW === fireParams.hrrMW;
                  return (
                    <tr
                      key={row.hrrMW}
                      className={isCurrent ? 'bg-blue-50/50 font-semibold' : 'hover:bg-slate-50'}
                    >
                      <td className="px-3 py-2 text-left font-semibold text-slate-900">
                        {row.hrrMW}
                      </td>
                      <td className="px-2 py-2 text-slate-600">{row.diameterM.toFixed(1)}</td>
                      <td className="px-2 py-2 text-slate-600">{row.flameHeightM.toFixed(1)}</td>
                      {SCREENING_THRESHOLDS.map((th) => (
                        <td key={th.id} className="px-2 py-2 text-slate-800">
                          {map[th.id] >= 65 ? '>65' : map[th.id].toFixed(1)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Section 3: Cross-Fuel Class Comparison at Active Fire Size */}
      <section className="rounded-md border border-slate-200 bg-white">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              3. Fuel Class Comparison at Q = {fireParams.hrrMW} MW (z = {zEvalM.toFixed(1)} m)
            </h2>
            <p className="text-xs text-slate-500">
              Shows how pool burning flux (q″_pool), flame core temperature, and soot obscuration alter
              safe clearance across highway tanker & cargo fuels
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500">
            All distances in meters ({distanceRef === 'center' ? 'center' : 'pool edge'})
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-right font-mono text-xs tabular-nums">
            <thead className="border-b border-slate-200 bg-slate-50 font-sans text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-2.5 text-left">Fuel Class</th>
                <th className="px-3 py-2.5">q″_pool</th>
                <th className="px-3 py-2.5">D (m)</th>
                <th className="px-3 py-2.5">L_f (m)</th>
                <th className="px-3 py-2.5">Peak AST</th>
                <th className="px-3 py-2.5 text-sky-700">Public 80°C</th>
                <th className="px-3 py-2.5 text-cyan-700">FF 150°C</th>
                <th className="px-3 py-2.5 text-amber-700">Cables 280°C</th>
                <th className="px-3 py-2.5 text-orange-700">Stay/Conc 380°C</th>
                <th className="px-3 py-2.5 text-red-700">Steel 500°C</th>
                <th className="px-4 py-2.5 text-red-900">Crit 600°C</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sweep.fuelComparisonRows.map((fRow) => {
                const map =
                  distanceRef === 'center' ? fRow.standoffCenterM : fRow.standoffEdgeM;
                const isSelected = fRow.fuelId === selectedFuel;
                return (
                  <tr
                    key={fRow.fuelId}
                    onClick={() => setSelectedFuel(fRow.fuelId)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="px-4 py-2.5 text-left font-sans font-medium text-slate-900 whitespace-nowrap">
                      {fRow.fuelName}
                    </td>
                    <td className="px-3 py-2.5 text-slate-500">
                      {fRow.heatFluxMWm2.toFixed(2)} MW/m²
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">{fRow.diameterM.toFixed(1)}</td>
                    <td className="px-3 py-2.5 text-slate-700">{fRow.flameHeightM.toFixed(1)}</td>
                    <td className="px-3 py-2.5 font-semibold text-red-700">
                      {fRow.peakAstAtOriginC.toFixed(0)} °C
                    </td>
                    <td className="px-3 py-2.5 text-slate-800">{map.public.toFixed(1)}</td>
                    <td className="px-3 py-2.5 text-slate-800">{map.firefighter.toFixed(1)}</td>
                    <td className="px-3 py-2.5 text-slate-800">{map.cables.toFixed(1)}</td>
                    <td className="px-3 py-2.5 text-slate-800">{map['stay-concrete'].toFixed(1)}</td>
                    <td className="px-3 py-2.5 text-slate-800">{map['steel-damage'].toFixed(1)}</td>
                    <td className="px-4 py-2.5 text-slate-800">{map['steel-crit'].toFixed(1)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 4: Normalized Master Curve & Simplified Fitted Equations */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Normalized Master AST Curve (r / L_f) */}
        <div className="rounded-md border border-slate-200 bg-white p-4 xl:col-span-6">
          <div className="mb-3">
            <h2 className="text-sm font-semibold text-slate-900">
              4. Normalized Master AST Curve (r / L_f Collapse)
            </h2>
            <p className="text-xs text-slate-500">
              Fire sizes 20–150 MW ({activeFuelSpec.shortName}, z = {zEvalM.toFixed(1)} m) plotted
              against dimensionless distance r / L_f with closed-form regression overlay
            </p>
          </div>

          <svg viewBox={`0 0 ${chart2W} ${chart2H}`} className="w-full overflow-visible">
            {[0, 200, 400, 600, 800, 1000, 1200].map((tC) => {
              const y = toY2(tC);
              return (
                <g key={tC}>
                  <line
                    x1={pad2.left}
                    y1={y}
                    x2={pad2.left + plot2W}
                    y2={y}
                    stroke={tC === 500 || tC === 600 ? '#FCA5A5' : '#E2E8F0'}
                    strokeWidth={1}
                  />
                  <text
                    x={pad2.left - 8}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-slate-500 font-mono text-[10px]"
                  >
                    {tC}°
                  </text>
                </g>
              );
            })}

            {[0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5].map((u) => {
              const x = toX2(u);
              return (
                <g key={u}>
                  <line
                    x1={x}
                    y1={pad2.top}
                    x2={x}
                    y2={pad2.top + plot2H}
                    stroke="#F1F5F9"
                    strokeWidth={1}
                  />
                  <text
                    x={x}
                    y={pad2.top + plot2H + 15}
                    textAnchor="middle"
                    className="fill-slate-500 font-mono text-[10px]"
                  >
                    {u.toFixed(1)}
                  </text>
                </g>
              );
            })}

            {/* Threshold horizontal reference dashed lines (500°C Steel Pass, 280°C Cables) */}
            <line
              x1={pad2.left}
              y1={toY2(500)}
              x2={pad2.left + plot2W}
              y2={toY2(500)}
              stroke="#DC2626"
              strokeWidth={1}
              strokeDasharray="4 3"
            />
            <text
              x={pad2.left + plot2W - 4}
              y={toY2(500) - 4}
              textAnchor="end"
              className="fill-red-700 font-mono text-[9px]"
            >
              500 °C Steel Pass
            </text>

            <line
              x1={pad2.left}
              y1={toY2(280)}
              x2={pad2.left + plot2W}
              y2={toY2(280)}
              stroke="#CA8A04"
              strokeWidth={1}
              strokeDasharray="4 3"
            />
            <text
              x={pad2.left + plot2W - 4}
              y={toY2(280) - 4}
              textAnchor="end"
              className="fill-amber-700 font-mono text-[9px]"
            >
              280 °C Cables
            </text>

            {/* Individual HRR series */}
            {sweep.masterCurves.map((series) => {
              const color = MASTER_SERIES_COLORS[series.hrrMW] ?? '#475569';
              const d = series.points
                .filter((p) => p.rOverLf <= maxROverLf)
                .map(
                  (p, i) => `${i === 0 ? 'M' : 'L'}${toX2(p.rOverLf).toFixed(1)},${toY2(p.astC).toFixed(1)}`
                )
                .join(' ');
              return (
                <path
                  key={series.hrrMW}
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth={1.75}
                  opacity={0.85}
                />
              );
            })}

            {/* Fitted Master Regression Curve */}
            <path
              d={fittedCurvePath}
              fill="none"
              stroke="#0F172A"
              strokeWidth={2.25}
              strokeDasharray="6 3"
            />

            <rect
              x={pad2.left}
              y={pad2.top}
              width={plot2W}
              height={plot2H}
              fill="none"
              stroke="#CBD5E1"
              strokeWidth={1}
            />
            <text
              x={pad2.left + plot2W / 2}
              y={chart2H - 4}
              textAnchor="middle"
              className="fill-slate-600 text-[11px] font-medium"
            >
              Dimensionless Radial Distance r / L_f
            </text>
          </svg>

          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[11px] text-slate-600">
            {sweep.masterCurves.map((s) => (
              <span key={s.hrrMW} className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2 w-3 rounded-xs"
                  style={{ backgroundColor: MASTER_SERIES_COLORS[s.hrrMW] ?? '#475569' }}
                />
                {s.hrrMW} MW
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5 font-sans font-medium text-slate-900">
              <span className="inline-block w-4 border-t-2 border-dashed border-slate-900" />
              Fitted Master Law (R² = {sweep.fittedMasterEquation.rSquared.toFixed(3)})
            </span>
          </div>
        </div>

        {/* Simplified Fitted Closed-Form Screening Equations */}
        <div className="flex flex-col justify-between gap-4 rounded-md border border-slate-200 bg-white p-4 xl:col-span-6">
          <div className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Simplified Closed-Form Screening Equations
              </h2>
              <p className="text-xs text-slate-500">
                Fitted directly to the {activeFuelSpec.shortName} sweep at z = {zEvalM.toFixed(1)} m (
                {BASIS_OPTIONS.find((o) => o.id === basis)?.label})
              </p>
            </div>

            {/* Universal Decay Equation Box */}
            <div className="rounded border border-slate-200 bg-slate-50 px-3.5 py-2.5 font-mono text-xs text-slate-800 tabular-nums">
              <div className="font-sans text-[11px] font-semibold text-slate-500">
                Master Radial AST Equation (valid for 0 ≤ r / L_f ≤ 3.5)
              </div>
              <div className="mt-1 text-sm font-semibold text-slate-900">
                AST(r, Q) = {windParams.ambientTempC} + {sweep.fittedMasterEquation.deltaTMaxC.toFixed(0)} / [1 +{' '}
                {sweep.fittedMasterEquation.paramA.toFixed(2)} · (r / L_f)^{sweep.fittedMasterEquation.paramB.toFixed(2)}] °C
              </div>
              <div className="mt-1 text-[11px] text-slate-600">
                R² = {sweep.fittedMasterEquation.rSquared.toFixed(3)} · RMSE ={' '}
                {sweep.fittedMasterEquation.rmseC.toFixed(1)} °C · Conservative +95% envelope margin = +
                {sweep.fittedMasterEquation.upperMarginC.toFixed(0)} °C
              </div>
            </div>

            {/* Stand-Off Power Laws Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-xs tabular-nums">
                <thead className="border-b border-slate-200 bg-slate-50 font-sans text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-2.5 py-2">Threshold</th>
                    <th className="px-2.5 py-2">Conservative Formula (Q in MW)</th>
                    <th className="px-2.5 py-2 text-right">R²</th>
                    <th className="px-2.5 py-2 text-right">Max Err</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sweep.fittedStandoffLaws.map((law) => (
                    <tr key={law.thresholdId}>
                      <td className="px-2.5 py-1.5 font-sans font-medium text-slate-900 whitespace-nowrap">
                        {law.thresholdLabel}
                      </td>
                      <td className="px-2.5 py-1.5 text-slate-800 whitespace-nowrap">
                        {law.valid ? (
                          <span>
                            r_safe = <strong>{law.kConservative.toFixed(2)}</strong> · Q^
                            <strong>{law.exponentAlpha.toFixed(2)}</strong> m
                            <span className="ml-1.5 text-[10px] text-slate-400">
                              (best-fit k={law.kNominal.toFixed(2)})
                            </span>
                          </span>
                        ) : (
                          <span className="font-sans text-[11px] text-slate-400">
                            Not exceeded / out of fit range at z = {zEvalM.toFixed(1)} m
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-1.5 text-right text-slate-600">
                        {law.valid ? law.rSquared.toFixed(3) : '—'}
                      </td>
                      <td className="px-2.5 py-1.5 text-right text-slate-600">
                        {law.valid ? `${law.maxAbsErrorM.toFixed(1)} m` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <p className="border-t border-slate-100 pt-2.5 text-[11px] leading-relaxed text-slate-500">
            Screening caveats: (1) Below-threshold distances guarantee PASS regardless of fire duration;
            exceedances require checking duration vs. thermal mass (Am/V or concrete cover). (2) Life-safety
            distances reflect thermal radiation only—downwind smoke visibility/toxicity extends farther.
            (3) Curb-confined elongated spills on crowned decks should measure clear distance from the nearest
            burning pool edge.
          </p>
        </div>
      </section>
    </div>
  );
};
