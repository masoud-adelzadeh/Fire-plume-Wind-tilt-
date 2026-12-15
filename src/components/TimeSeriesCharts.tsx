import React, { useState } from 'react';
import type { FullSimulationOutput, TierMode } from '../engine/types';

interface TimeSeriesChartsProps {
  simulation: FullSimulationOutput;
  tierMode: TierMode;
  playheadIdx: number;
  onScrubPlayhead: (idx: number) => void;
  ambientTempC: number;
}

export const TimeSeriesCharts: React.FC<TimeSeriesChartsProps> = ({
  simulation,
  tierMode,
  playheadIdx,
  onScrubPlayhead,
  ambientTempC,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const timesMin = simulation.timesSec.map((t) => t / 60);
  const maxMin = timesMin[timesMin.length - 1] || 45;
  const n = timesMin.length;

  const activeWindSeries =
    tierMode === 'tier2'
      ? simulation.tier2.sampleWind
      : tierMode === 'tier4'
        ? simulation.tier4.sampleWind
        : simulation.tier3.sampleWind;

  // --- Chart 1: AST Time History & Envelopes ---
  const astW = 620;
  const astH = 215;
  const pad = { left: 48, right: 16, top: 14, bottom: 28 };
  const plotW = astW - pad.left - pad.right;
  const plotH = astH - pad.top - pad.bottom;

  const yMinAst = Math.min(0, Math.floor(ambientTempC / 50) * 50);
  const maxObservedAst = Math.max(
    simulation.tier1.peakAstC,
    simulation.tier2.peakAstMaxC,
    simulation.tier3.peakAstMaxC,
    300
  );
  const yMaxAst = Math.ceil((maxObservedAst + 60) / 100) * 100;

  const xScale = (idx: number) => pad.left + (idx / Math.max(1, n - 1)) * plotW;
  const yScaleAst = (val: number) =>
    pad.top + plotH - ((val - yMinAst) / Math.max(1, yMaxAst - yMinAst)) * plotH;

  const toPolyline = (arr: number[], yFn: (v: number) => number) =>
    arr.map((v, i) => `${xScale(i).toFixed(1)},${yFn(v).toFixed(1)}`).join(' ');

  const toBandPath = (upper: number[], lower: number[], yFn: (v: number) => number) => {
    if (upper.length === 0) return '';
    const topPts = upper.map((v, i) => `${i === 0 ? 'M' : 'L'}${xScale(i).toFixed(1)},${yFn(v).toFixed(1)}`);
    const botPts = [...lower]
      .reverse()
      .map((v, revI) => {
        const i = lower.length - 1 - revI;
        return `L${xScale(i).toFixed(1)},${yFn(v).toFixed(1)}`;
      });
    return `${topPts.join(' ')} ${botPts.join(' ')} Z`;
  };

  // --- Chart 2: Synthetic Wind Speed & Direction ---
  const windW = 500;
  const windH = 215;
  const wPad = { left: 44, right: 44, top: 14, bottom: 28 };
  const wPlotW = windW - wPad.left - wPad.right;
  const wPlotH = windH - wPad.top - wPad.bottom;

  const maxWindVal = Math.max(
    6,
    Math.ceil(Math.max(...activeWindSeries.map((s) => s.speedMs), simulation.deckMeanWindMs * 1.6) / 2) * 2
  );
  const wxScale = (idx: number) => wPad.left + (idx / Math.max(1, n - 1)) * wPlotW;
  const wySpeed = (v: number) => wPad.top + wPlotH - (v / maxWindVal) * wPlotH;
  const wyDir = (deg: number) => wPad.top + wPlotH - (deg / 360) * wPlotH;

  const inspectIdx = hoverIdx !== null ? hoverIdx : playheadIdx;
  const safeInspect = Math.min(n - 1, Math.max(0, inspectIdx));

  const handleSvgPointer = (
    e: React.PointerEvent<SVGSVGElement>,
    width: number,
    leftPad: number,
    rightPad: number,
    scrub: boolean
  ) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    const frac = Math.max(0, Math.min(1, (relX - leftPad) / (width - leftPad - rightPad)));
    const idx = Math.round(frac * (n - 1));
    setHoverIdx(idx);
    if (scrub) onScrubPlayhead(idx);
  };

  const astTicks = 5;
  const timeTicks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      {/* AST Envelope & Tier Comparison Chart */}
      <div className="rounded-md border border-slate-200 bg-white p-3.5 xl:col-span-7">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-slate-900">
              Adiabatic Surface Temperature (AST) — Tiers 1 to 4
            </h3>
            <p className="text-[11px] text-slate-500">
              P50–P95 bands across {simulation.ensembleCount} realizations; Tier 4 adds wind-driven h_c(U) cooling.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums">
            <span className="text-red-700">
              T1: {simulation.tier1.astSeriesC[safeInspect]?.toFixed(0)}°C
            </span>
            <span className="text-amber-700">
              T2: {simulation.tier2.astStats.p95[safeInspect]?.toFixed(0)}°C
            </span>
            <span className="text-cyan-700">
              T3: {simulation.tier3.astStats.p95[safeInspect]?.toFixed(0)}°C
            </span>
            <span className="text-emerald-700">
              T4: {simulation.tier4.astStats.p95[safeInspect]?.toFixed(0)}°C
            </span>
          </div>
        </div>

        <svg
          viewBox={`0 0 ${astW} ${astH}`}
          className="h-[205px] w-full cursor-crosshair select-none"
          onPointerMove={(e) => handleSvgPointer(e, astW, pad.left, pad.right, e.buttons === 1)}
          onPointerDown={(e) => handleSvgPointer(e, astW, pad.left, pad.right, true)}
          onPointerLeave={() => setHoverIdx(null)}
        >
          {/* Horizontal grid lines */}
          {Array.from({ length: astTicks + 1 }, (_, i) => {
            const val = yMinAst + ((yMaxAst - yMinAst) * i) / astTicks;
            const y = yScaleAst(val);
            return (
              <g key={i}>
                <line x1={pad.left} y1={y} x2={astW - pad.right} y2={y} stroke="#E2E8F0" strokeWidth={1} />
                <text
                  x={pad.left - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate-500 font-mono text-[10px]"
                >
                  {val.toFixed(0)}
                </text>
              </g>
            );
          })}

          {/* Vertical time grid */}
          {timeTicks.map((f, i) => {
            const x = pad.left + f * plotW;
            return (
              <g key={i}>
                <line x1={x} y1={pad.top} x2={x} y2={pad.top + plotH} stroke="#F1F5F9" strokeWidth={1} />
                <text
                  x={x}
                  y={astH - 8}
                  textAnchor="middle"
                  className="fill-slate-500 font-mono text-[10px]"
                >
                  {(f * maxMin).toFixed(0)}m
                </text>
              </g>
            );
          })}

          {/* Tier 2 Band (P50-P95) */}
          {(tierMode === 'all' || tierMode === 'tier2') && (
            <>
              <path
                d={toBandPath(simulation.tier2.astStats.p95, simulation.tier2.astStats.p50, yScaleAst)}
                fill="rgba(217, 119, 6, 0.14)"
              />
              <polyline
                fill="none"
                stroke="#D97706"
                strokeWidth={1.75}
                points={toPolyline(simulation.tier2.astStats.p95, yScaleAst)}
              />
              <polyline
                fill="none"
                stroke="#D97706"
                strokeWidth={1.1}
                strokeDasharray="4 3"
                points={toPolyline(simulation.tier2.astStats.p50, yScaleAst)}
              />
            </>
          )}

          {/* Tier 3 Band (P50-P95) */}
          {(tierMode === 'all' || tierMode === 'tier3') && (
            <>
              <path
                d={toBandPath(simulation.tier3.astStats.p95, simulation.tier3.astStats.p50, yScaleAst)}
                fill="rgba(8, 145, 178, 0.15)"
              />
              <polyline
                fill="none"
                stroke="#0891B2"
                strokeWidth={1.75}
                points={toPolyline(simulation.tier3.astStats.p95, yScaleAst)}
              />
              <polyline
                fill="none"
                stroke="#0891B2"
                strokeWidth={1.1}
                strokeDasharray="4 3"
                points={toPolyline(simulation.tier3.astStats.p50, yScaleAst)}
              />
            </>
          )}

          {/* Tier 4 Band (P50-P95 with forced wind cooling) */}
          {(tierMode === 'all' || tierMode === 'tier4') && (
            <>
              <path
                d={toBandPath(simulation.tier4.astStats.p95, simulation.tier4.astStats.p50, yScaleAst)}
                fill="rgba(5, 150, 105, 0.14)"
              />
              <polyline
                fill="none"
                stroke="#059669"
                strokeWidth={1.85}
                points={toPolyline(simulation.tier4.astStats.p95, yScaleAst)}
              />
              <polyline
                fill="none"
                stroke="#059669"
                strokeWidth={1.1}
                strokeDasharray="4 3"
                points={toPolyline(simulation.tier4.astStats.p50, yScaleAst)}
              />
            </>
          )}

          {/* Active Sample Realization */}
          {tierMode !== 'tier1' && (
            <polyline
              fill="none"
              stroke="#0F172A"
              strokeWidth={1.1}
              strokeOpacity={0.55}
              points={toPolyline(
                tierMode === 'tier2'
                  ? simulation.tier2.astStats.sampleRealization
                  : tierMode === 'tier4'
                    ? simulation.tier4.astStats.sampleRealization
                    : simulation.tier3.astStats.sampleRealization,
                yScaleAst
              )}
            />
          )}

          {/* Tier 1 Worst-Case Ceiling */}
          <polyline
            fill="none"
            stroke="#DC2626"
            strokeWidth={2}
            points={toPolyline(simulation.tier1.astSeriesC, yScaleAst)}
          />

          {/* Playhead vertical line */}
          <line
            x1={xScale(playheadIdx)}
            y1={pad.top}
            x2={xScale(playheadIdx)}
            y2={pad.top + plotH}
            stroke="#2563EB"
            strokeWidth={1.5}
          />

          {/* Hover hairline */}
          {hoverIdx !== null && (
            <line
              x1={xScale(hoverIdx)}
              y1={pad.top}
              x2={xScale(hoverIdx)}
              y2={pad.top + plotH}
              stroke="#64748B"
              strokeWidth={1}
              strokeDasharray="2 2"
            />
          )}
        </svg>

        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3.5 bg-red-600" />
            Tier 1 Worst-Case
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3.5 bg-amber-600" />
            Tier 2 P95 (dashed P50)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3.5 bg-cyan-600" />
            Tier 3 P95
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3.5 bg-emerald-600" />
            Tier 4 Cooling P95
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3.5 bg-slate-800/60" />
            Single Run
          </span>
        </div>
      </div>

      {/* Synthetic Wind Speed & Direction Chart */}
      <div className="rounded-md border border-slate-200 bg-white p-3.5 xl:col-span-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-slate-900">
              Synthetic Deck Wind Series ({tierMode === 'tier2' ? 'Tier 2 Fixed Dir' : 'Tier 3 Full Wind'})
            </h3>
            <p className="text-[11px] text-slate-500">
              Kaimal turbulence speed U(t) and O–U direction meander φ(t).
            </p>
          </div>
          <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
            <span className="text-blue-700">
              {activeWindSeries[safeInspect]?.speedMs.toFixed(1)} m/s
            </span>
            <span className="text-teal-700">
              {activeWindSeries[safeInspect]?.dirDeg.toFixed(0)}°
            </span>
          </div>
        </div>

        <svg
          viewBox={`0 0 ${windW} ${windH}`}
          className="h-[205px] w-full cursor-crosshair select-none"
          onPointerMove={(e) => handleSvgPointer(e, windW, wPad.left, wPad.right, e.buttons === 1)}
          onPointerDown={(e) => handleSvgPointer(e, windW, wPad.left, wPad.right, true)}
          onPointerLeave={() => setHoverIdx(null)}
        >
          {/* Left Axis (Speed m/s) & Right Axis (Direction deg) */}
          {[0, 0.25, 0.5, 0.75, 1].map((frac, i) => {
            const y = wPad.top + wPlotH * (1 - frac);
            const speedVal = frac * maxWindVal;
            const degVal = frac * 360;
            return (
              <g key={i}>
                <line x1={wPad.left} y1={y} x2={windW - wPad.right} y2={y} stroke="#E2E8F0" strokeWidth={1} />
                <text x={wPad.left - 6} y={y + 3} textAnchor="end" className="fill-blue-700 font-mono text-[10px]">
                  {speedVal.toFixed(0)}
                </text>
                <text
                  x={windW - wPad.right + 6}
                  y={y + 3}
                  textAnchor="start"
                  className="fill-teal-700 font-mono text-[10px]"
                >
                  {degVal.toFixed(0)}°
                </text>
              </g>
            );
          })}

          {timeTicks.map((f, i) => {
            const x = wPad.left + f * wPlotW;
            return (
              <text key={i} x={x} y={windH - 8} textAnchor="middle" className="fill-slate-500 font-mono text-[10px]">
                {(f * maxMin).toFixed(0)}m
              </text>
            );
          })}

          {/* Mean Deck Wind reference */}
          <line
            x1={wPad.left}
            y1={wySpeed(simulation.deckMeanWindMs)}
            x2={windW - wPad.right}
            y2={wySpeed(simulation.deckMeanWindMs)}
            stroke="#93C5FD"
            strokeWidth={1}
            strokeDasharray="3 3"
          />

          {/* Direction series */}
          <polyline
            fill="none"
            stroke="#0D9488"
            strokeWidth={1.4}
            strokeDasharray="4 2"
            points={activeWindSeries
              .map((s, i) => `${wxScale(i).toFixed(1)},${wyDir(s.dirDeg).toFixed(1)}`)
              .join(' ')}
          />

          {/* Speed series */}
          <polyline
            fill="none"
            stroke="#2563EB"
            strokeWidth={1.8}
            points={activeWindSeries
              .map((s, i) => `${wxScale(i).toFixed(1)},${wySpeed(s.speedMs).toFixed(1)}`)
              .join(' ')}
          />

          {/* Playhead */}
          <line
            x1={wxScale(playheadIdx)}
            y1={wPad.top}
            x2={wxScale(playheadIdx)}
            y2={wPad.top + wPlotH}
            stroke="#0F172A"
            strokeWidth={1.25}
          />
        </svg>

        <div className="mt-1 flex flex-wrap items-center justify-between text-[11px] text-slate-600">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 bg-blue-600" />
              Speed U(t) (m/s)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3.5 border-t border-dashed border-teal-600" />
              Direction φ(t) (deg)
            </span>
          </div>
          <span className="font-mono text-slate-500 tabular-nums">
            Deck mean: {simulation.deckMeanWindMs.toFixed(1)} m/s
          </span>
        </div>
      </div>
    </div>
  );
};
