import React, { useState } from 'react';
import { STEEL_ARCHETYPES } from '../engine/presets';
import type { FullSimulationOutput, ProbeLocation, SteelArchetype, WindParams } from '../engine/types';

interface ArchetypesViewProps {
  simulation: FullSimulationOutput;
  windParams: WindParams;
  probe: ProbeLocation;
}

const CrossSectionSchematic: React.FC<{ id: SteelArchetype['id'] }> = ({ id }) => {
  if (id === 'truss') {
    return (
      <svg viewBox="0 0 64 64" className="h-14 w-14 shrink-0" aria-label="Light truss angle section">
        <rect x="4" y="4" width="56" height="56" fill="#F8FAFC" stroke="#E2E8F0" />
        <path
          d="M18 14 H26 V38 H50 V46 H18 Z"
          fill="#334155"
          stroke="#0F172A"
          strokeWidth="1.2"
        />
        <path d="M12 30 H16 M34 52 V48 M34 10 V14 M54 42 H50" stroke="#DC2626" strokeWidth="1.2" />
      </svg>
    );
  }
  if (id === 'igirder') {
    return (
      <svg viewBox="0 0 64 64" className="h-14 w-14 shrink-0" aria-label="Steel plate I-girder section">
        <rect x="4" y="4" width="56" height="56" fill="#F8FAFC" stroke="#E2E8F0" />
        <rect x="8" y="10" width="48" height="7" fill="#CBD5E1" stroke="#64748B" strokeWidth="1" />
        <path
          d="M18 17 H46 V22 H35 V44 H48 V50 H16 V44 H29 V22 H18 Z"
          fill="#334155"
          stroke="#0F172A"
          strokeWidth="1.2"
        />
        <path d="M32 56 V52 M12 33 H24 M52 33 H40" stroke="#DC2626" strokeWidth="1.2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 64 64" className="h-14 w-14 shrink-0" aria-label="Heavy box girder plate section">
      <rect x="4" y="4" width="56" height="56" fill="#F8FAFC" stroke="#E2E8F0" />
      <path
        d="M10 14 H54 V20 H50 V40 H54 V50 H10 V40 H14 V20 H10 Z M20 20 V40 H44 V20 Z"
        fill="#334155"
        fillRule="evenodd"
        stroke="#0F172A"
        strokeWidth="1.2"
      />
      <path d="M22 56 V52 M32 56 V52 M42 56 V52" stroke="#DC2626" strokeWidth="1.3" />
    </svg>
  );
};

export const ArchetypesView: React.FC<ArchetypesViewProps> = ({
  simulation,
  windParams,
  probe,
}) => {
  const [radialArchetypeId, setRadialArchetypeId] = useState<SteelArchetype['id']>('igirder');
  const [dimMode, setDimMode] = useState<'tier1' | 'tier3' | 'tier4'>('tier1');

  const timesMin = simulation.timesSec.map((t) => t / 60);
  const maxMin = timesMin[timesMin.length - 1] || 45;
  const n = timesMin.length;

  const yMin = Math.min(0, Math.floor(windParams.ambientTempC / 50) * 50);
  const maxSteelGlobal = Math.max(
    400,
    ...STEEL_ARCHETYPES.map((a) => simulation.tier1.peakSteelByArchetype[a.id] ?? 0)
  );
  const yMax = Math.ceil((maxSteelGlobal + 80) / 100) * 100;

  // Radial sweep chart dimensions
  const radW = 760;
  const radH = 240;
  const rPad = { left: 50, right: 20, top: 18, bottom: 34 };
  const rPlotW = radW - rPad.left - rPad.right;
  const rPlotH = radH - rPad.top - rPad.bottom;
  const maxRad = simulation.radialSweep[simulation.radialSweep.length - 1]?.radiusM || 22;
  const maxRadTemp = Math.max(
    500,
    Math.ceil(
      (Math.max(...simulation.radialSweep.map((p) => p.tier1AstC), 500) + 60) / 100
    ) * 100
  );

  const rxScale = (r: number) => rPad.left + (r / maxRad) * rPlotW;
  const ryScale = (t: number) =>
    rPad.top + rPlotH - ((t - yMin) / Math.max(1, maxRadTemp - yMin)) * rPlotH;

  // Dimensionless Master Curve chart dimensions
  const dmW = 680;
  const dmH = 230;
  const dPad = { left: 48, right: 18, top: 16, bottom: 34 };
  const dPlotW = dmW - dPad.left - dPad.right;
  const dPlotH = dmH - dPad.top - dPad.bottom;
  const maxTau = 5.0;
  const dxTau = (tau: number) => dPad.left + (Math.min(maxTau, tau) / maxTau) * dPlotW;
  const dyTheta = (theta: number) => dPad.top + dPlotH - Math.min(1.05, Math.max(0, theta)) * dPlotH;

  const archColors: Record<SteelArchetype['id'], string> = {
    truss: '#DC2626',
    igirder: '#2563EB',
    boxgirder: '#059669',
  };

  return (
    <div className="mx-auto max-w-[1360px] space-y-8 p-6">
      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            Steel Bridge Archetypes, Tier 4 Wind Cooling & Dimensionless Master Curves
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Evaluating three unprotected bridge steel section factors at probe ({probe.x.toFixed(1)},{' '}
            {probe.y.toFixed(1)}, {probe.z.toFixed(1)}) m across Tiers 1–4 using Eurocode 3 RK4 integration and dimensionless thermal scaling.
          </p>
        </div>
        <div className="font-mono text-xs text-slate-500 tabular-nums">
          T1–T3 h_c = 25 · T4 mean h_c = {simulation.tier4.meanHcWm2K.toFixed(0)} W/(m²·K) · T∞ = {windParams.ambientTempC} °C
        </div>
      </div>

      {/* 3 Archetype Heating & Cooling Curve Cards */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {STEEL_ARCHETYPES.map((arch) => {
          const fit = simulation.reductionFits.find((f) => f.archetypeId === arch.id);
          const t1Rk4 = simulation.tier1.steelSeriesByArchetype[arch.id] ?? [];
          const t1Semi = simulation.tier1.semiClosedSteelByArchetype[arch.id] ?? [];
          const t2P95 = simulation.tier2.steelStatsByArchetype[arch.id]?.p95 ?? [];
          const t3P95 = simulation.tier3.steelStatsByArchetype[arch.id]?.p95 ?? [];
          const t4P95 = simulation.tier4.steelStatsByArchetype[arch.id]?.p95 ?? [];

          const cw = 380;
          const ch = 190;
          const cp = { left: 42, right: 12, top: 12, bottom: 26 };
          const pw = cw - cp.left - cp.right;
          const ph = ch - cp.top - cp.bottom;
          const xs = (i: number) => cp.left + (i / Math.max(1, n - 1)) * pw;
          const ys = (v: number) => cp.top + ph - ((v - yMin) / Math.max(1, yMax - yMin)) * ph;
          const line = (arr: number[]) =>
            arr.map((v, i) => `${xs(i).toFixed(1)},${ys(v).toFixed(1)}`).join(' ');

          return (
            <div key={arch.id} className="flex flex-col rounded-md border border-slate-200 bg-white p-4">
              <div className="flex items-start gap-3">
                <CrossSectionSchematic id={arch.id} />
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-slate-500">
                    {arch.code} · Am/V = {arch.sectionFactor} m⁻¹ · t_eq ≈ {arch.equivThicknessMm} mm
                  </div>
                  <h2 className="mt-0.5 text-sm font-semibold text-slate-900">{arch.name}</h2>
                  <p className="mt-0.5 text-xs text-slate-500">{arch.exampleSection}</p>
                </div>
              </div>

              <p className="mt-3 text-xs leading-relaxed text-slate-600">{arch.description}</p>

              {/* Key Peak Metrics across Tiers 1-4 */}
              <div className="mt-3 grid grid-cols-4 gap-2 border-y border-slate-100 py-2.5 font-mono tabular-nums">
                <div>
                  <div className="text-[10px] text-slate-500">Tier 1</div>
                  <div className="text-sm font-semibold text-red-700">
                    {simulation.tier1.peakSteelByArchetype[arch.id]?.toFixed(0)}°C
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Tier 2 P95</div>
                  <div className="text-sm font-semibold text-amber-700">
                    {simulation.tier2.peakSteelP95ByArchetype[arch.id]?.toFixed(0)}°C
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Tier 3 P95</div>
                  <div className="text-sm font-semibold text-cyan-700">
                    {simulation.tier3.peakSteelP95ByArchetype[arch.id]?.toFixed(0)}°C
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Tier 4 P95</div>
                  <div className="text-sm font-semibold text-emerald-700">
                    {simulation.tier4.peakSteelP95ByArchetype[arch.id]?.toFixed(0)}°C
                  </div>
                </div>
              </div>

              {/* Steel Temperature Time-History SVG */}
              <svg viewBox={`0 0 ${cw} ${ch}`} className="mt-3 h-[180px] w-full">
                {[0, 0.25, 0.5, 0.75, 1].map((frac, idx) => {
                  const val = yMin + (yMax - yMin) * frac;
                  const y = ys(val);
                  return (
                    <g key={idx}>
                      <line x1={cp.left} y1={y} x2={cw - cp.right} y2={y} stroke="#E2E8F0" strokeWidth={1} />
                      <text x={cp.left - 5} y={y + 3} textAnchor="end" className="fill-slate-500 font-mono text-[10px]">
                        {val.toFixed(0)}
                      </text>
                    </g>
                  );
                })}
                {[0, 0.5, 1].map((f, idx) => (
                  <text
                    key={idx}
                    x={cp.left + f * pw}
                    y={ch - 6}
                    textAnchor="middle"
                    className="fill-slate-500 font-mono text-[10px]"
                  >
                    {(f * maxMin).toFixed(0)} min
                  </text>
                ))}

                {550 >= yMin && 550 <= yMax && (
                  <>
                    <line
                      x1={cp.left}
                      y1={ys(550)}
                      x2={cw - cp.right}
                      y2={ys(550)}
                      stroke="#94A3B8"
                      strokeWidth={1}
                      strokeDasharray="2 3"
                    />
                    <text x={cw - cp.right - 2} y={ys(550) - 3} textAnchor="end" className="fill-slate-400 font-mono text-[9px]">
                      550°C ref
                    </text>
                  </>
                )}

                <polyline fill="none" stroke="#DC2626" strokeWidth={1.9} points={line(t1Rk4)} />
                <polyline
                  fill="none"
                  stroke="#0F172A"
                  strokeWidth={1.1}
                  strokeDasharray="2 3"
                  points={line(t1Semi)}
                />
                <polyline fill="none" stroke="#D97706" strokeWidth={1.5} points={line(t2P95)} />
                <polyline fill="none" stroke="#0891B2" strokeWidth={1.6} points={line(t3P95)} />
                <polyline fill="none" stroke="#059669" strokeWidth={2.0} points={line(t4P95)} />
              </svg>

              <div className="mt-2 flex items-center justify-between text-[11px] font-mono text-slate-500 tabular-nums">
                <span>τ_s ≈ {fit?.tauThermalMin.toFixed(1)} min · Π_W = {fit?.piWind.toFixed(2)}</span>
                <span className="text-emerald-700">
                  Cool Δ: {(fit?.tier4CoolingDeltaC ?? 0) >= 0 ? '−' : '+'}
                  {Math.abs(fit?.tier4CoolingDeltaC ?? 0).toFixed(0)}°C
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Dimensionless Thermal-Inertia Master Curve Section */}
      <div className="rounded-md border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Dimensionless Thermal-Inertia Master Curve: Θ_s vs. τ = t / τ_s
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Normalizing time by each section’s thermal constant τ_s collapses all three archetypes onto a single master curve in Tier 1, while exposing how wind-to-inertia ratio Π_W = τ_meander / τ_s separates them under fluctuating wind and forced cooling.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
            {(
              [
                { id: 'tier1', label: 'Tier 1 Collapse' },
                { id: 'tier3', label: 'Tier 3 P95' },
                { id: 'tier4', label: 'Tier 4 Cooling P95' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setDimMode(m.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  dimMode === m.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <svg viewBox={`0 0 ${dmW} ${dmH}`} className="h-[225px] w-full">
              {[0, 0.25, 0.5, 0.75, 1.0].map((th, i) => {
                const y = dyTheta(th);
                return (
                  <g key={i}>
                    <line x1={dPad.left} y1={y} x2={dmW - dPad.right} y2={y} stroke="#E2E8F0" strokeWidth={1} />
                    <text x={dPad.left - 6} y={y + 3} textAnchor="end" className="fill-slate-500 font-mono text-[10px]">
                      {th.toFixed(2)}
                    </text>
                  </g>
                );
              })}
              {[0, 1, 2, 3, 4, 5].map((tauTick) => {
                const x = dxTau(tauTick);
                return (
                  <g key={tauTick}>
                    <line x1={x} y1={dPad.top} x2={x} y2={dPad.top + dPlotH} stroke="#F1F5F9" strokeWidth={1} />
                    <text x={x} y={dmH - 10} textAnchor="middle" className="fill-slate-500 font-mono text-[10px]">
                      τ = {tauTick}
                    </text>
                  </g>
                );
              })}

              {/* Ideal Linearized Exponential Reference 1 - exp(-tau) */}
              <polyline
                fill="none"
                stroke="#64748B"
                strokeWidth={1.4}
                strokeDasharray="5 4"
                points={Array.from({ length: 51 }, (_, i) => {
                  const tau = (i / 50) * maxTau;
                  return `${dxTau(tau).toFixed(1)},${dyTheta(1 - Math.exp(-tau)).toFixed(1)}`;
                }).join(' ')}
              />

              {/* Archetype Dimensionless Curves */}
              {STEEL_ARCHETYPES.map((arch) => {
                const fit = simulation.reductionFits.find((f) => f.archetypeId === arch.id);
                if (!fit) return null;
                const pts = fit.dimensionlessCurve
                  .filter((p) => p.tau <= maxTau)
                  .map((p) => {
                    const yVal =
                      dimMode === 'tier1'
                        ? p.thetaTier1
                        : dimMode === 'tier3'
                          ? p.thetaTier3P95
                          : p.thetaTier4P95;
                    return `${dxTau(p.tau).toFixed(1)},${dyTheta(yVal).toFixed(1)}`;
                  })
                  .join(' ');
                return (
                  <polyline
                    key={arch.id}
                    fill="none"
                    stroke={archColors[arch.id]}
                    strokeWidth={2.2}
                    points={pts}
                  />
                );
              })}
            </svg>

            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-slate-500" />
                Ideal 1 − exp(−τ)
              </span>
              {STEEL_ARCHETYPES.map((a) => (
                <span key={a.id} className="flex items-center gap-1.5">
                  <span
                    className="inline-block h-0.5 w-4"
                    style={{ backgroundColor: archColors[a.id] }}
                  />
                  {a.shortName}
                </span>
              ))}
            </div>
          </div>

          <div className="flex flex-col justify-center lg:col-span-5">
            <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 font-sans font-medium">Archetype</th>
                  <th className="py-2 text-right font-medium">τ_s (m)</th>
                  <th className="py-2 text-right font-medium">Π_F</th>
                  <th className="py-2 text-right font-medium">Π_W</th>
                  <th className="py-2 text-right font-medium">N_R</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {STEEL_ARCHETYPES.map((arch) => {
                  const fit = simulation.reductionFits.find((f) => f.archetypeId === arch.id);
                  return (
                    <tr key={arch.id} className="text-slate-800">
                      <td className="py-2.5 font-sans font-medium text-slate-900">{arch.shortName}</td>
                      <td className="py-2.5 text-right">{fit?.tauThermalMin.toFixed(1)}</td>
                      <td className="py-2.5 text-right">{fit?.piFire.toFixed(2)}</td>
                      <td className="py-2.5 text-right text-blue-700">{fit?.piWind.toFixed(2)}</td>
                      <td className="py-2.5 text-right text-slate-500">{fit?.radiationNumberNr.toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-3 text-xs leading-relaxed text-slate-600">
              When Π_W &gt; 0.5 (slender members), steel tracks individual wind shifts and cools faster in Tier 4. When Π_W &lt; 0.3 (heavy box girders), thermal inertia acts as a low-pass filter integrating the mean heat flux.
            </p>
          </div>
        </div>
      </div>

      {/* Quantitative Summary Table */}
      <div className="rounded-md border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">
          Conservatism Margins, Tier 4 Cooling Effect & Semi-Closed Verification
        </h2>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">Archetype</th>
                <th className="px-2 py-2 font-medium text-right">Am/V</th>
                <th className="px-2 py-2 font-medium text-right">T1 RK4 (°C)</th>
                <th className="px-2 py-2 font-medium text-right">Semi-Closed RMSE</th>
                <th className="px-2 py-2 font-medium text-right">T2 P95 (°C)</th>
                <th className="px-2 py-2 font-medium text-right">T3 P95 (°C)</th>
                <th className="px-2 py-2 font-medium text-right">T4 P95 (°C)</th>
                <th className="px-2 py-2 font-medium text-right">T4 Cool Δ vs T3</th>
                <th className="pl-2 py-2 font-medium text-right">ΔT (T4 / T1)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {STEEL_ARCHETYPES.map((arch) => {
                const fit = simulation.reductionFits.find((f) => f.archetypeId === arch.id);
                return (
                  <tr key={arch.id} className="text-slate-800">
                    <td className="py-2.5 pr-3 font-sans font-medium text-slate-900">
                      {arch.code}: {arch.shortName}
                    </td>
                    <td className="px-2 py-2.5 text-right">{arch.sectionFactor}</td>
                    <td className="px-2 py-2.5 text-right font-semibold text-red-700">
                      {simulation.tier1.peakSteelByArchetype[arch.id]?.toFixed(1)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-slate-500">
                      ±{fit?.semiClosedRmseC.toFixed(1)}°C
                    </td>
                    <td className="px-2 py-2.5 text-right font-semibold text-amber-700">
                      {simulation.tier2.peakSteelP95ByArchetype[arch.id]?.toFixed(1)}
                    </td>
                    <td className="px-2 py-2.5 text-right font-semibold text-cyan-700">
                      {simulation.tier3.peakSteelP95ByArchetype[arch.id]?.toFixed(1)}
                    </td>
                    <td className="px-2 py-2.5 text-right font-semibold text-emerald-700">
                      {simulation.tier4.peakSteelP95ByArchetype[arch.id]?.toFixed(1)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-emerald-700">
                      {(fit?.tier4CoolingDeltaC ?? 0) >= 0 ? '−' : '+'}
                      {Math.abs(fit?.tier4CoolingDeltaC ?? 0).toFixed(1)}°C
                    </td>
                    <td className="pl-2 py-2.5 text-right font-semibold text-slate-900">
                      {((fit?.tier4P95Ratio ?? 0) * 100).toFixed(1)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Radial Distance Envelope Sweep */}
      <div className="rounded-md border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Spatial Envelope Sweep vs. Radial Distance from Fire (at z = {probe.z.toFixed(1)} m)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Evaluated along prevailing wind azimuth ({windParams.prevailingDirDeg}°) comparing Tiers 1–4.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
            {STEEL_ARCHETYPES.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setRadialArchetypeId(a.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  radialArchetypeId === a.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {a.shortName}
              </button>
            ))}
          </div>
        </div>

        <svg viewBox={`0 0 ${radW} ${radH}`} className="mt-4 h-[230px] w-full">
          {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
            const tVal = yMin + (maxRadTemp - yMin) * f;
            const y = ryScale(tVal);
            return (
              <g key={idx}>
                <line x1={rPad.left} y1={y} x2={radW - rPad.right} y2={y} stroke="#E2E8F0" strokeWidth={1} />
                <text x={rPad.left - 8} y={y + 3} textAnchor="end" className="fill-slate-500 font-mono text-[10px]">
                  {tVal.toFixed(0)}°C
                </text>
              </g>
            );
          })}
          {simulation.radialSweep.map((pt) => (
            <text
              key={pt.radiusM}
              x={rxScale(pt.radiusM)}
              y={radH - 10}
              textAnchor="middle"
              className="fill-slate-500 font-mono text-[10px]"
            >
              {pt.radiusM} m
            </text>
          ))}

          <polyline
            fill="none"
            stroke="#FCA5A5"
            strokeWidth={1.5}
            strokeDasharray="5 3"
            points={simulation.radialSweep
              .map((p) => `${rxScale(p.radiusM).toFixed(1)},${ryScale(p.tier1AstC).toFixed(1)}`)
              .join(' ')}
          />
          <polyline
            fill="none"
            stroke="#DC2626"
            strokeWidth={2.1}
            points={simulation.radialSweep
              .map(
                (p) =>
                  `${rxScale(p.radiusM).toFixed(1)},${ryScale(p.tier1SteelC[radialArchetypeId] ?? 20).toFixed(1)}`
              )
              .join(' ')}
          />
          <polyline
            fill="none"
            stroke="#D97706"
            strokeWidth={1.8}
            points={simulation.radialSweep
              .map(
                (p) =>
                  `${rxScale(p.radiusM).toFixed(1)},${ryScale(p.tier2SteelP95C[radialArchetypeId] ?? 20).toFixed(1)}`
              )
              .join(' ')}
          />
          <polyline
            fill="none"
            stroke="#0891B2"
            strokeWidth={1.8}
            points={simulation.radialSweep
              .map(
                (p) =>
                  `${rxScale(p.radiusM).toFixed(1)},${ryScale(p.tier3SteelP95C[radialArchetypeId] ?? 20).toFixed(1)}`
              )
              .join(' ')}
          />
          <polyline
            fill="none"
            stroke="#059669"
            strokeWidth={2.1}
            points={simulation.radialSweep
              .map(
                (p) =>
                  `${rxScale(p.radiusM).toFixed(1)},${ryScale(p.tier4SteelP95C[radialArchetypeId] ?? 20).toFixed(1)}`
              )
              .join(' ')}
          />
        </svg>

        <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-600">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-red-300" />
            Tier 1 Peak AST
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-red-600" />
            Tier 1 Steel
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-amber-600" />
            Tier 2 P95 Steel
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-cyan-600" />
            Tier 3 P95 Steel
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-emerald-600" />
            Tier 4 Wind-Cooled P95 Steel
          </span>
        </div>
      </div>
    </div>
  );
};
