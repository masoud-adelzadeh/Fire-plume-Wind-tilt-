import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  evaluateHrrMW,
  evaluatePlumePoint,
  evaluateTier1WorstCasePoint,
} from '../engine/plumeAstModel';
import type {
  FireParams,
  FullSimulationOutput,
  ProbeLocation,
  SpatialViewMode,
  TierMode,
  WindParams,
} from '../engine/types';

interface SpatialCanvasProps {
  windParams: WindParams;
  fireParams: FireParams;
  probe: ProbeLocation;
  onProbeChange: (next: ProbeLocation) => void;
  simulation: FullSimulationOutput;
  tierMode: TierMode;
  viewMode: SpatialViewMode;
  playheadIdx: number;
  showHeatmap: boolean;
  showDeckGuide: boolean;
}

const DOMAIN_RADIUS_M = 20; // Plan view spans [-20, +20] m in X and Y
const ELEV_X_MIN = -14;
const ELEV_X_MAX = 22;
const ELEV_Z_MAX = 20;

/**
 * Calibrated discrete-step thermal color ramp (Clinical Lab white-slate -> amber -> vermilion -> crimson)
 */
function astTempToRgb(tempC: number, ambientC: number): [number, number, number] {
  const norm = Math.max(0, Math.min(1, (tempC - ambientC) / (1050 - ambientC)));
  // 6 calibrated anchor stops
  const stops: Array<[number, number, number, number]> = [
    [0.0, 248, 250, 252], // #F8FAFC ambient canvas
    [0.14, 241, 245, 249], // #F1F5F9 cool slate
    [0.3, 254, 243, 199], // #FEF3C7 warm amber-100
    [0.52, 251, 191, 36], // #FBBF24 amber-400
    [0.74, 234, 88, 12], // #EA580C orange-600
    [0.9, 185, 28, 28], // #B91C1C red-700
    [1.0, 127, 29, 29], // #7F1D1D red-900
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i];
    const [t1, r1, g1, b1] = stops[i + 1];
    if (norm >= t0 && norm <= t1) {
      const f = (norm - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(r0 + (r1 - r0) * f),
        Math.round(g0 + (g1 - g0) * f),
        Math.round(b0 + (b1 - b0) * f),
      ];
    }
  }
  return [127, 29, 29];
}

export const SpatialCanvas: React.FC<SpatialCanvasProps> = ({
  windParams,
  fireParams,
  probe,
  onProbeChange,
  simulation,
  tierMode,
  viewMode,
  playheadIdx,
  showHeatmap,
  showDeckGuide,
}) => {
  const planCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const elevCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [draggingPanel, setDraggingPanel] = useState<'plan' | 'elevation' | null>(null);
  const [hoverCoord, setHoverCoord] = useState<{ panel: 'plan' | 'elevation'; label: string } | null>(null);

  const safeIdx = Math.min(simulation.timesSec.length - 1, Math.max(0, playheadIdx));
  const currentTimeSec = simulation.timesSec[safeIdx] ?? 0;
  const currentHrrMW = evaluateHrrMW(fireParams, currentTimeSec);

  // Active wind state for instantaneous visualization
  const activeWind = useMemo(() => {
    if (tierMode === 'tier1') {
      return {
        speedMs: simulation.tier1.optimalWindMs,
        dirDeg: simulation.tier1.optimalDirDeg,
        label: 'Tier 1 worst-case steady wind',
      };
    }
    if (tierMode === 'tier2') {
      const w = simulation.tier2.sampleWind[safeIdx];
      return {
        speedMs: w?.speedMs ?? simulation.deckMeanWindMs,
        dirDeg: w?.dirDeg ?? windParams.prevailingDirDeg,
        label: 'Tier 2 fixed-direction realization',
      };
    }
    if (tierMode === 'tier4') {
      const w = simulation.tier4.sampleWind[safeIdx];
      return {
        speedMs: w?.speedMs ?? simulation.deckMeanWindMs,
        dirDeg: w?.dirDeg ?? windParams.prevailingDirDeg,
        label: 'Tier 4 wind + forced cooling',
      };
    }
    const w = simulation.tier3.sampleWind[safeIdx];
    return {
      speedMs: w?.speedMs ?? simulation.deckMeanWindMs,
      dirDeg: w?.dirDeg ?? windParams.prevailingDirDeg,
      label: 'Tier 3 full wind realization',
    };
  }, [tierMode, simulation, safeIdx, windParams.prevailingDirDeg]);

  const evalOpts = useMemo(
    () => ({
      useForcedConvectionCooling: tierMode === 'tier4',
      enableSoffitCeilingJet:
        fireParams.firePosition === 'under-deck' && fireParams.enableSoffitCeilingJet,
      deckClearanceM: fireParams.deckClearanceM,
      fuelTypeId: fireParams.fuelTypeId,
    }),
    [
      tierMode,
      fireParams.firePosition,
      fireParams.enableSoffitCeilingJet,
      fireParams.deckClearanceM,
      fireParams.fuelTypeId,
    ]
  );

  // Precompute Tier 1 axisymmetric radial profile at current probe.z so Plan heatmap renders instantly
  const tier1RadialLookup = useMemo(() => {
    if (tierMode !== 'tier1') return null;
    const steps = 64;
    const maxR = DOMAIN_RADIUS_M * 1.45;
    const vals = new Float32Array(steps);
    for (let i = 0; i < steps; i++) {
      const r = (i / (steps - 1)) * maxR;
      vals[i] = evaluateTier1WorstCasePoint(
        { x: r, y: 0, z: probe.z },
        fireParams.hrrMW,
        fireParams.diameterM,
        fireParams.radiativeFraction,
        windParams.maxEnvelopeWind,
        windParams.ambientTempC,
        evalOpts
      ).state.astC;
    }
    return { vals, maxR };
  }, [
    tierMode,
    probe.z,
    fireParams.hrrMW,
    fireParams.diameterM,
    fireParams.radiativeFraction,
    windParams.maxEnvelopeWind,
    windParams.ambientTempC,
    evalOpts,
  ]);

  // Precompute Tier 1 Elevation lookup (r, z) grid
  const tier1ElevGrid = useMemo(() => {
    if (tierMode !== 'tier1') return null;
    const nx = 44;
    const nz = 30;
    const grid = new Float32Array(nx * nz);
    for (let iz = 0; iz < nz; iz++) {
      const z = Math.max(0.3, ((nz - 1 - iz) / (nz - 1)) * ELEV_Z_MAX);
      for (let ix = 0; ix < nx; ix++) {
        const x = ELEV_X_MIN + (ix / (nx - 1)) * (ELEV_X_MAX - ELEV_X_MIN);
        const r = Math.abs(x);
        grid[iz * nx + ix] = evaluateTier1WorstCasePoint(
          { x: r, y: 0, z },
          fireParams.hrrMW,
          fireParams.diameterM,
          fireParams.radiativeFraction,
          windParams.maxEnvelopeWind,
          windParams.ambientTempC,
          evalOpts
        ).state.astC;
      }
    }
    return { grid, nx, nz };
  }, [
    tierMode,
    fireParams.hrrMW,
    fireParams.diameterM,
    fireParams.radiativeFraction,
    windParams.maxEnvelopeWind,
    windParams.ambientTempC,
    evalOpts,
  ]);

  // Instantaneous probe readout (relative to fire lane center)
  const instantProbeState = useMemo(() => {
    return evaluatePlumePoint(
      { x: probe.x, y: probe.y - fireParams.fireOffsetYM, z: probe.z },
      tierMode === 'tier1' ? fireParams.hrrMW : currentHrrMW,
      fireParams.diameterM,
      fireParams.radiativeFraction,
      activeWind.speedMs,
      activeWind.dirDeg,
      windParams.ambientTempC,
      evalOpts
    );
  }, [probe, tierMode, fireParams, currentHrrMW, activeWind, windParams.ambientTempC, evalOpts]);

  // Draw Plan View (X-Y plane at z = probe.z)
  useEffect(() => {
    const canvas = planCanvasRef.current;
    if (!canvas || viewMode === 'elevation') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width));
    const h = Math.max(240, Math.round(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pad = { left: 42, right: 16, top: 20, bottom: 32 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    const plotSize = Math.min(plotW, plotH);
    const ox = pad.left + (plotW - plotSize) / 2;
    const oy = pad.top + (plotH - plotSize) / 2;

    const toPxX = (xm: number) => ox + ((xm + DOMAIN_RADIUS_M) / (2 * DOMAIN_RADIUS_M)) * plotSize;
    const toPxY = (ym: number) => oy + ((DOMAIN_RADIUS_M - ym) / (2 * DOMAIN_RADIUS_M)) * plotSize;

    // Background
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    // 1. AST Thermal Heatmap
    if (showHeatmap) {
      const res = 54;
      const off = document.createElement('canvas');
      off.width = res;
      off.height = res;
      const octx = off.getContext('2d');
      if (octx) {
        const img = octx.createImageData(res, res);
        for (let py = 0; py < res; py++) {
          const ym = DOMAIN_RADIUS_M - ((py + 0.5) / res) * (2 * DOMAIN_RADIUS_M);
          const yRel = ym - fireParams.fireOffsetYM;
          for (let px = 0; px < res; px++) {
            const xm = -DOMAIN_RADIUS_M + ((px + 0.5) / res) * (2 * DOMAIN_RADIUS_M);
            let astC: number;
            if (tierMode === 'tier1' && tier1RadialLookup) {
              const r = Math.hypot(xm, yRel);
              const idxF = Math.min(
                tier1RadialLookup.vals.length - 1,
                (r / tier1RadialLookup.maxR) * (tier1RadialLookup.vals.length - 1)
              );
              const lo = Math.floor(idxF);
              const hi = Math.min(tier1RadialLookup.vals.length - 1, lo + 1);
              astC =
                tier1RadialLookup.vals[lo] +
                (tier1RadialLookup.vals[hi] - tier1RadialLookup.vals[lo]) * (idxF - lo);
            } else {
              astC = evaluatePlumePoint(
                { x: xm, y: yRel, z: probe.z },
                currentHrrMW,
                fireParams.diameterM,
                fireParams.radiativeFraction,
                activeWind.speedMs,
                activeWind.dirDeg,
                windParams.ambientTempC,
                evalOpts
              ).astC;
            }
            const [rC, gC, bC] = astTempToRgb(astC, windParams.ambientTempC);
            const offset = (py * res + px) * 4;
            img.data[offset] = rC;
            img.data[offset + 1] = gC;
            img.data[offset + 2] = bC;
            img.data[offset + 3] = 235;
          }
        }
        octx.putImageData(img, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(off, ox, oy, plotSize, plotSize);
      }
    }

    // 2. Grid lines & distance rings
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.1)';
    ctx.lineWidth = 1;
    for (let m = -20; m <= 20; m += 5) {
      const gx = toPxX(m);
      const gy = toPxY(m);
      ctx.beginPath();
      ctx.moveTo(gx, oy);
      ctx.lineTo(gx, oy + plotSize);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(ox, gy);
      ctx.lineTo(ox + plotSize, gy);
      ctx.stroke();
    }

    // Concentric radial rings (5m, 10m, 15m) centered on active fire lane
    const fireOriginX = toPxX(0);
    const fireOriginY = toPxY(fireParams.fireOffsetYM);
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.18)';
    for (const rRing of [5, 10, 15]) {
      const rPx = (rRing / (2 * DOMAIN_RADIUS_M)) * plotSize;
      ctx.beginPath();
      ctx.arc(fireOriginX, fireOriginY, rPx, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 3. Bridge Deck Corridor outline (schematic 12.6m roadway deck running East-West along X)
    if (showDeckGuide) {
      const deckHalfWidth = 6.3;
      const isOnDeck = fireParams.firePosition === 'on-deck';
      const yTop = toPxY(deckHalfWidth);
      const yBot = toPxY(-deckHalfWidth);

      if (isOnDeck) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.05)';
        ctx.fillRect(ox, yTop, plotSize, yBot - yTop);
        // Dashed amber roadway centerline
        ctx.strokeStyle = 'rgba(217, 119, 6, 0.65)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.moveTo(ox, toPxY(0));
        ctx.lineTo(ox + plotSize, toPxY(0));
        ctx.stroke();
        // Dashed lane dividers at +/- 2.8 m
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.42)';
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 6]);
        ctx.beginPath();
        ctx.moveTo(ox, toPxY(2.8));
        ctx.lineTo(ox + plotSize, toPxY(2.8));
        ctx.moveTo(ox, toPxY(-2.8));
        ctx.lineTo(ox + plotSize, toPxY(-2.8));
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.strokeStyle = isOnDeck ? 'rgba(30, 41, 59, 0.72)' : 'rgba(30, 41, 59, 0.45)';
      ctx.lineWidth = isOnDeck ? 1.75 : 1.25;
      ctx.setLineDash(isOnDeck ? [] : [6, 4]);
      ctx.beginPath();
      ctx.moveTo(ox, yTop);
      ctx.lineTo(ox + plotSize, yTop);
      ctx.moveTo(ox, yBot);
      ctx.lineTo(ox + plotSize, yBot);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(30, 41, 59, 0.72)';
      ctx.font = '10px "IBM Plex Mono", monospace';
      ctx.fillText(
        isOnDeck
          ? `Bridge roadway deck (12.6 m · fire Y = ${fireParams.fireOffsetYM >= 0 ? '+' : ''}${fireParams.fireOffsetYM.toFixed(1)} m)`
          : 'Overhead bridge deck corridor (12.6 m)',
        ox + 6,
        yTop - 5
      );
    }

    // 4. Prevailing wind meander sector cone (Tier 3 / Tier 4 / All)
    if (tierMode === 'tier3' || tierMode === 'tier4' || tierMode === 'all') {
      const cx0 = fireOriginX;
      const cy0 = fireOriginY;
      const radPrev = (windParams.prevailingDirDeg * Math.PI) / 180;
      const spread = (windParams.dirMeanderStdDeg * Math.PI) / 180;
      const coneR = plotSize * 0.42;
      ctx.save();
      ctx.fillStyle = 'rgba(8, 145, 178, 0.08)';
      ctx.strokeStyle = 'rgba(8, 145, 178, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx0, cy0);
      // Canvas Y is flipped relative to Cartesian Y
      ctx.arc(cx0, cy0, coneR, -(radPrev + spread), -(radPrev - spread), false);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 5. Fire Pool Footprint at active lane position (0, fireOffsetYM)
    const poolR = Math.max(4, ((fireParams.diameterM / 2) / (2 * DOMAIN_RADIUS_M)) * plotSize);
    ctx.fillStyle = 'rgba(220, 38, 38, 0.25)';
    ctx.strokeStyle = '#DC2626';
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.arc(fireOriginX, fireOriginY, poolR, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();

    // 6. Projected Flame Centerline Vector at height z = probe.z
    const tiltRad = (instantProbeState.tiltDeg * Math.PI) / 180;
    const dirRad = (activeWind.dirDeg * Math.PI) / 180;
    const projHoriz = Math.min(18, Math.tan(tiltRad) * probe.z);
    const tipX = toPxX(projHoriz * Math.cos(dirRad));
    const tipY = toPxY(fireParams.fireOffsetYM + projHoriz * Math.sin(dirRad));

    if (tierMode !== 'tier1') {
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(fireOriginX, fireOriginY);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();

      // Plume centerline intersection marker at height z
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(tipX, tipY, 3.5, 0, 2 * Math.PI);
      ctx.fill();
    }

    // 7. Interactive Target Structural Probe Crosshair
    const prX = toPxX(probe.x);
    const prY = toPxY(probe.y);
    ctx.strokeStyle = '#2563EB';
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.arc(prX, prY, 7, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(prX - 11, prY);
    ctx.lineTo(prX + 11, prY);
    ctx.moveTo(prX, prY - 11);
    ctx.lineTo(prX, prY + 11);
    ctx.stroke();

    // Probe label
    ctx.fillStyle = '#0F172A';
    ctx.font = '600 10px "IBM Plex Mono", monospace';
    const labelX = prX + 12 > ox + plotSize - 85 ? prX - 88 : prX + 11;
    const labelY = prY - 8 < oy + 14 ? prY + 16 : prY - 8;
    ctx.fillText(`(${probe.x.toFixed(1)}, ${probe.y.toFixed(1)}) m`, labelX, labelY);

    // Plot border & axis ticks
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, plotSize, plotSize);

    ctx.fillStyle = '#475569';
    ctx.font = '10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    for (let m = -20; m <= 20; m += 10) {
      ctx.fillText(`${m}`, toPxX(m), oy + plotSize + 14);
    }
    ctx.fillText('X (m)', ox + plotSize / 2, oy + plotSize + 26);

    ctx.textAlign = 'right';
    for (let m = -20; m <= 20; m += 10) {
      ctx.fillText(`${m}`, ox - 6, toPxY(m) + 3);
    }
    ctx.textAlign = 'left';
  }, [
    viewMode,
    showHeatmap,
    showDeckGuide,
    tierMode,
    tier1RadialLookup,
    probe,
    currentHrrMW,
    fireParams,
    activeWind,
    windParams,
    instantProbeState.tiltDeg,
  ]);

  // Draw Elevation View (vertical slice along active wind direction or probe azimuth)
  useEffect(() => {
    const canvas = elevCanvasRef.current;
    if (!canvas || viewMode === 'plan') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width));
    const h = Math.max(240, Math.round(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pad = { left: 42, right: 16, top: 20, bottom: 32 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    const toPxX = (sHoriz: number) =>
      pad.left + ((sHoriz - ELEV_X_MIN) / (ELEV_X_MAX - ELEV_X_MIN)) * plotW;
    const toPxZ = (zm: number) => pad.top + ((ELEV_Z_MAX - zm) / ELEV_Z_MAX) * plotH;

    // Slice azimuth: along active wind direction (so tilted plume always lies cleanly in the elevation plane)
    const sliceDirDeg = tierMode === 'tier1' ? simulation.tier1.optimalDirDeg : activeWind.dirDeg;
    const sliceRad = (sliceDirDeg * Math.PI) / 180;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    // 1. AST Elevation Heatmap
    if (showHeatmap) {
      if (tierMode === 'tier1' && tier1ElevGrid) {
        const { grid, nx, nz } = tier1ElevGrid;
        const off = document.createElement('canvas');
        off.width = nx;
        off.height = nz;
        const octx = off.getContext('2d');
        if (octx) {
          const img = octx.createImageData(nx, nz);
          for (let i = 0; i < grid.length; i++) {
            const [rC, gC, bC] = astTempToRgb(grid[i], windParams.ambientTempC);
            img.data[i * 4] = rC;
            img.data[i * 4 + 1] = gC;
            img.data[i * 4 + 2] = bC;
            img.data[i * 4 + 3] = 235;
          }
          octx.putImageData(img, 0, 0);
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(off, pad.left, pad.top, plotW, plotH);
        }
      } else {
        const nx = 48;
        const nz = 32;
        const off = document.createElement('canvas');
        off.width = nx;
        off.height = nz;
        const octx = off.getContext('2d');
        if (octx) {
          const img = octx.createImageData(nx, nz);
          for (let iz = 0; iz < nz; iz++) {
            const z = Math.max(0.25, ((nz - 1 - iz) / (nz - 1)) * ELEV_Z_MAX);
            for (let ix = 0; ix < nx; ix++) {
              const sH = ELEV_X_MIN + ((ix + 0.5) / nx) * (ELEV_X_MAX - ELEV_X_MIN);
              const astC = evaluatePlumePoint(
                { x: sH * Math.cos(sliceRad), y: sH * Math.sin(sliceRad), z },
                currentHrrMW,
                fireParams.diameterM,
                fireParams.radiativeFraction,
                activeWind.speedMs,
                activeWind.dirDeg,
                windParams.ambientTempC,
                evalOpts
              ).astC;
              const [rC, gC, bC] = astTempToRgb(astC, windParams.ambientTempC);
              const idx = (iz * nx + ix) * 4;
              img.data[idx] = rC;
              img.data[idx + 1] = gC;
              img.data[idx + 2] = bC;
              img.data[idx + 3] = 235;
            }
          }
          octx.putImageData(img, 0, 0);
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(off, pad.left, pad.top, plotW, plotH);
        }
      }
    }

    // 2. Grid lines
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.1)';
    ctx.lineWidth = 1;
    for (let x = -10; x <= 20; x += 5) {
      const gx = toPxX(x);
      ctx.beginPath();
      ctx.moveTo(gx, pad.top);
      ctx.lineTo(gx, pad.top + plotH);
      ctx.stroke();
    }
    for (let z = 0; z <= ELEV_Z_MAX; z += 4) {
      const gz = toPxZ(z);
      ctx.beginPath();
      ctx.moveTo(pad.left, gz);
      ctx.lineTo(pad.left + plotW, gz);
      ctx.stroke();
    }

    // 3. Bridge Geometry Reference (On-Deck Roadway + Overhead Truss vs. Under-Deck Soffit)
    if (showDeckGuide) {
      const refZ = Math.min(ELEV_Z_MAX - 1, fireParams.deckClearanceM);
      const pyRef = toPxZ(refZ);
      if (fireParams.firePosition === 'on-deck') {
        // Solid roadway deck & girder band along z = 0 baseline
        ctx.fillStyle = 'rgba(51, 65, 85, 0.22)';
        ctx.fillRect(pad.left, toPxZ(0) - 2, plotW, 6);
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(pad.left, toPxZ(0));
        ctx.lineTo(pad.left + plotW, toPxZ(0));
        ctx.stroke();

        // Overhead truss top chord reference line at z = deckClearanceM
        ctx.strokeStyle = 'rgba(51, 65, 85, 0.65)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(pad.left, pyRef);
        ctx.lineTo(pad.left + plotW, pyRef);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#334155';
        ctx.font = '10px "IBM Plex Mono", monospace';
        ctx.fillText(`Overhead truss top chord z = ${fireParams.deckClearanceM.toFixed(1)} m`, pad.left + 8, pyRef - 6);
        ctx.fillText('Bridge roadway deck (z = 0)', pad.left + 8, toPxZ(0) - 8);
      } else {
        ctx.fillStyle = 'rgba(30, 41, 59, 0.12)';
        ctx.fillRect(pad.left, pyRef - 10, plotW, 10);
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(pad.left, pyRef);
        ctx.lineTo(pad.left + plotW, pyRef);
        ctx.stroke();

        ctx.fillStyle = '#334155';
        ctx.font = '10px "IBM Plex Mono", monospace';
        ctx.fillText(`Deck soffit z = ${fireParams.deckClearanceM.toFixed(1)} m`, pad.left + 8, pyRef - 14);
      }
    }

    // 4. Fire base bar at z = 0 (roadway deck surface in on-deck mode, ground in under-deck mode)
    const fireLeft = toPxX(-fireParams.diameterM / 2);
    const fireRight = toPxX(fireParams.diameterM / 2);
    ctx.fillStyle = '#DC2626';
    ctx.fillRect(fireLeft, toPxZ(0) - 4, Math.max(4, fireRight - fireLeft), 4);

    // 5. Tilted Flame Centerline
    const tiltRad = (instantProbeState.tiltDeg * Math.PI) / 180;
    const Lf = instantProbeState.flameHeightM;
    const flameTipX = Math.sin(tiltRad) * Lf;
    const flameTipZ = Math.cos(tiltRad) * Lf;
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(toPxX(0), toPxZ(0));
    ctx.lineTo(toPxX(flameTipX), toPxZ(Math.min(ELEV_Z_MAX, flameTipZ)));
    ctx.stroke();
    ctx.setLineDash([]);

    // 6. Probe projection onto elevation plane (relative to fire lane center)
    const relY = probe.y - fireParams.fireOffsetYM;
    const probeProjH =
      tierMode === 'tier1'
        ? Math.hypot(probe.x, relY)
        : probe.x * Math.cos(sliceRad) + relY * Math.sin(sliceRad);
    const pxProbe = toPxX(Math.max(ELEV_X_MIN, Math.min(ELEV_X_MAX, probeProjH)));
    const pzProbe = toPxZ(Math.max(0.5, Math.min(ELEV_Z_MAX, probe.z)));

    ctx.strokeStyle = '#2563EB';
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.arc(pxProbe, pzProbe, 7, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(pxProbe - 10, pzProbe);
    ctx.lineTo(pxProbe + 10, pzProbe);
    ctx.moveTo(pxProbe, pzProbe - 10);
    ctx.lineTo(pxProbe, pzProbe + 10);
    ctx.stroke();

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 10px "IBM Plex Mono", monospace';
    ctx.fillText(`z = ${probe.z.toFixed(1)} m`, Math.min(pad.left + plotW - 72, pxProbe + 10), Math.max(pad.top + 14, pzProbe - 8));

    // Border & ticks
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, plotW, plotH);

    ctx.fillStyle = '#475569';
    ctx.font = '10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    for (let x = -10; x <= 20; x += 5) {
      ctx.fillText(`${x}`, toPxX(x), pad.top + plotH + 14);
    }
    ctx.fillText(
      tierMode === 'tier1' ? 'Radial distance r (m)' : `Downwind axis s (m) along ${sliceDirDeg.toFixed(0)}°`,
      pad.left + plotW / 2,
      pad.top + plotH + 26
    );

    ctx.textAlign = 'right';
    for (let z = 0; z <= ELEV_Z_MAX; z += 4) {
      ctx.fillText(`${z}`, pad.left - 6, toPxZ(z) + 3);
    }
    ctx.textAlign = 'left';
  }, [
    viewMode,
    showHeatmap,
    showDeckGuide,
    tierMode,
    tier1ElevGrid,
    probe,
    currentHrrMW,
    fireParams,
    activeWind,
    windParams.ambientTempC,
    simulation.tier1.optimalDirDeg,
    instantProbeState.tiltDeg,
    instantProbeState.flameHeightM,
  ]);

  const handlePlanPointer = (e: React.PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const canvas = planCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const pad = { left: 42, right: 16, top: 20, bottom: 32 };
    const plotW = rect.width - pad.left - pad.right;
    const plotH = rect.height - pad.top - pad.bottom;
    const plotSize = Math.min(plotW, plotH);
    const ox = pad.left + (plotW - plotSize) / 2;
    const oy = pad.top + (plotH - plotSize) / 2;

    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const xm = ((localX - ox) / plotSize) * (2 * DOMAIN_RADIUS_M) - DOMAIN_RADIUS_M;
    const ym = DOMAIN_RADIUS_M - ((localY - oy) / plotSize) * (2 * DOMAIN_RADIUS_M);

    const clampedX = Math.max(-18, Math.min(18, Math.round(xm * 2) / 2));
    const clampedY = Math.max(-18, Math.min(18, Math.round(ym * 2) / 2));
    setHoverCoord({ panel: 'plan', label: `X ${clampedX.toFixed(1)} m, Y ${clampedY.toFixed(1)} m` });

    if (commit) {
      onProbeChange({ x: clampedX, y: clampedY, z: probe.z });
    }
  };

  const handleElevPointer = (e: React.PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const canvas = elevCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const pad = { left: 42, right: 16, top: 20, bottom: 32 };
    const plotW = rect.width - pad.left - pad.right;
    const plotH = rect.height - pad.top - pad.bottom;

    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const sH = ELEV_X_MIN + ((localX - pad.left) / plotW) * (ELEV_X_MAX - ELEV_X_MIN);
    const zm = ELEV_Z_MAX - ((localY - pad.top) / plotH) * ELEV_Z_MAX;

    const clampedR = Math.max(-12, Math.min(18, Math.round(sH * 2) / 2));
    const clampedZ = Math.max(1.0, Math.min(18.0, Math.round(zm * 2) / 2));
    setHoverCoord({ panel: 'elevation', label: `s ${clampedR.toFixed(1)} m, Z ${clampedZ.toFixed(1)} m` });

    if (commit) {
      const az = Math.hypot(probe.x, probe.y) > 0.2 ? Math.atan2(probe.y, probe.x) : (windParams.prevailingDirDeg * Math.PI) / 180;
      const newX = Math.round(clampedR * Math.cos(az) * 2) / 2;
      const newY = Math.round(clampedR * Math.sin(az) * 2) / 2;
      onProbeChange({ x: Math.max(-18, Math.min(18, newX)), y: Math.max(-18, Math.min(18, newY)), z: clampedZ });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Live Instrument Telemetry Strip above canvases */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-slate-200 pb-2.5 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
          <span>
            t = <strong className="text-slate-900">{(currentTimeSec / 60).toFixed(1)}</strong> min
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            U(t) = <strong className="text-slate-900">{activeWind.speedMs.toFixed(1)}</strong> m/s
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            Dir = <strong className="text-slate-900">{activeWind.dirDeg.toFixed(0)}°</strong>
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            Tilt θ = <strong className="text-slate-900">{instantProbeState.tiltDeg.toFixed(1)}°</strong>
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            h_c = <strong className="text-slate-900">{instantProbeState.hcUsedWm2K.toFixed(0)}</strong> W/m²K
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            Probe AST ={' '}
            <strong className="text-red-700">{instantProbeState.astC.toFixed(0)} °C</strong>
          </span>
        </div>

        {/* Thermal Scale Bar */}
        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-slate-500">
          <span>{windParams.ambientTempC}°C</span>
          <div
            className="h-2.5 w-28 rounded-xs border border-slate-200"
            style={{
              background:
                'linear-gradient(90deg, #F8FAFC 0%, #FEF3C7 30%, #FBBF24 52%, #EA580C 74%, #B91C1C 90%, #7F1D1D 100%)',
            }}
          />
          <span>1050°C</span>
        </div>
      </div>

      {/* Dual or Single Canvas Stage */}
      <div
        className={`grid gap-4 ${
          viewMode === 'split' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {viewMode !== 'elevation' && (
          <div className="relative rounded-md border border-slate-200 bg-white p-3">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900">
                Plan View (X–Y slice at z = {probe.z.toFixed(1)} m)
              </span>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {hoverCoord?.panel === 'plan' ? hoverCoord.label : 'Click or drag to move probe'}
              </span>
            </div>
            <canvas
              ref={planCanvasRef}
              className="h-[340px] w-full cursor-crosshair touch-none"
              onPointerDown={(e) => {
                setDraggingPanel('plan');
                handlePlanPointer(e, true);
              }}
              onPointerMove={(e) => handlePlanPointer(e, draggingPanel === 'plan')}
              onPointerUp={() => setDraggingPanel(null)}
              onPointerLeave={() => {
                setDraggingPanel(null);
                setHoverCoord(null);
              }}
            />
          </div>
        )}

        {viewMode !== 'plan' && (
          <div className="relative rounded-md border border-slate-200 bg-white p-3">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900">
                {fireParams.firePosition === 'on-deck'
                  ? 'Elevation Cross-Section (On-Deck Fire & Overhead Structure)'
                  : 'Elevation Cross-Section (Plume & Deck Soffit)'}
              </span>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {hoverCoord?.panel === 'elevation' ? hoverCoord.label : 'Click or drag to set height z'}
              </span>
            </div>
            <canvas
              ref={elevCanvasRef}
              className="h-[340px] w-full cursor-crosshair touch-none"
              onPointerDown={(e) => {
                setDraggingPanel('elevation');
                handleElevPointer(e, true);
              }}
              onPointerMove={(e) => handleElevPointer(e, draggingPanel === 'elevation')}
              onPointerUp={() => setDraggingPanel(null)}
              onPointerLeave={() => {
                setDraggingPanel(null);
                setHoverCoord(null);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
