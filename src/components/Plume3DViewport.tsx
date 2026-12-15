import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  AST_CONTOUR_LEVELS,
  buildStatisticalGridCsv,
  computeGrid3DMetrics,
  evaluateAstGrid3D,
  evaluateAstStatGrid3D,
  extractIsoSurfaceMarchingTetrahedra,
  type AstGrid3D,
  type GridStatMode,
} from '../engine/grid3dModel';
import { evaluateHrrMW } from '../engine/plumeAstModel';
import { getFuelSpec } from '../engine/presets';
import type {
  FireParams,
  FirePosition,
  FullSimulationOutput,
  ProbeLocation,
  TierMode,
  WindParams,
} from '../engine/types';

interface Plume3DViewportProps {
  windParams: WindParams;
  fireParams: FireParams;
  probe: ProbeLocation;
  simulation: FullSimulationOutput;
  tierMode: TierMode;
  onTierModeChange: (next: TierMode) => void;
  playheadIdx: number;
  onExportGridCsv: () => void;
}

type CameraPresetId = 'iso' | 'side' | 'top' | 'underdeck';
type ConcreteTier = Exclude<TierMode, 'all'>;

const TIER_3D_MODELS: Array<{ id: ConcreteTier; label: string; fullName: string }> = [
  { id: 'tier1', label: 'Tier 1: Envelope', fullName: 'Tier 1 (Worst-Case Envelope)' },
  { id: 'tier2', label: 'Tier 2: Fixed Dir', fullName: 'Tier 2 (Fixed Dir + Gusts)' },
  { id: 'tier3', label: 'Tier 3: Speed + Dir', fullName: 'Tier 3 (Speed + Dir Meander)' },
  { id: 'tier4', label: 'Tier 4: + Cooling', fullName: 'Tier 4 (Meander + Wind Cooling)' },
];

const CAMERA_PRESETS: Record<CameraPresetId, { pos: [number, number, number]; target: [number, number, number]; label: string }> = {
  iso: { pos: [24, 16, 24], target: [2, 5.5, 0], label: 'Isometric' },
  side: { pos: [0, 7.5, 34], target: [2, 6.0, 0], label: 'Side Elevation' },
  top: { pos: [0, 38, 0.5], target: [0, 0, 0], label: 'Top Plan' },
  underdeck: { pos: [14, 3.2, 16], target: [2, 5.2, 0], label: 'Under-Deck' },
};

const STAT_MODES: Array<{ id: GridStatMode; label: string }> = [
  { id: 'live', label: 'Live Animation' },
  { id: 'mean', label: 'Mean (μ)' },
  { id: 'mean1s', label: 'Mean + 1σ' },
  { id: 'mean2s', label: 'Mean + 2σ' },
  { id: 'p95', label: 'P95 Envelope' },
];

const _targetCamPos = new THREE.Vector3();
const _targetControlsLook = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _dirVec = new THREE.Vector3();
const _quat = new THREE.Quaternion();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createGroundGridTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 0, size, size);

    // Subtle concrete/ground tone inside 48m x 48m domain
    const pxPerM = size / 48;
    const cx = size / 2;
    const cy = size / 2;

    // 2m minor grid
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.18)';
    ctx.lineWidth = 1;
    for (let m = -24; m <= 24; m += 2) {
      const p = cx + m * pxPerM;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    // 5m major grid
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.34)';
    ctx.lineWidth = 1.5;
    for (let m = -20; m <= 20; m += 5) {
      const p = cx + m * pxPerM;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    // Radial distance rings at 5m, 10m, 15m, 20m
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.42)';
    ctx.lineWidth = 2;
    for (const r of [5, 10, 15, 20]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * pxPerM, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#334155';
      ctx.font = '600 18px "IBM Plex Mono", monospace';
      ctx.fillText(`${r}m`, cx + r * pxPerM + 6, cy - 6);
    }
    ctx.setLineDash([]);

    // Cardinal labels
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 22px "IBM Plex Mono", monospace';
    ctx.fillText('+X (East)', size - 150, cy - 12);
    ctx.fillText('+Y (North)', cx + 10, 34);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Creates a crisp procedural asphalt bridge roadway texture (46 m x 11.7 m) with shoulder stripes,
 * dashed yellow centerline, and subtle 5 m engineering stationing markers around the fire pool.
 */
function createRoadwayDeckTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const width = 1024;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Weathered highway asphalt deck surface
    ctx.fillStyle = '#4B5563';
    ctx.fillRect(0, 0, width, height);

    const pxPerM = width / 46;
    const cx = width / 2;
    const cy = height / 2;

    // Subtle 5m longitudinal station lines
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.16)';
    ctx.lineWidth = 1.5;
    for (let m = -20; m <= 20; m += 5) {
      const x = cx + m * pxPerM;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();

      ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
      ctx.font = '600 13px "IBM Plex Mono", monospace';
      ctx.fillText(`${m >= 0 ? '+' : ''}${m}m`, x + 4, height - 10);
    }

    // Solid white shoulder edge lines
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 16);
    ctx.lineTo(width, 16);
    ctx.moveTo(0, height - 16);
    ctx.lineTo(width, height - 16);
    ctx.stroke();

    // Dashed white traffic lane dividers (separating inner & outer lanes at +/-2.8m)
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.55)';
    ctx.lineWidth = 3;
    ctx.setLineDash([22, 24]);
    ctx.beginPath();
    ctx.moveTo(0, cy - 60);
    ctx.lineTo(width, cy - 60);
    ctx.moveTo(0, cy + 60);
    ctx.lineTo(width, cy + 60);
    ctx.stroke();
    ctx.setLineDash([]);

    // Double solid/dashed amber highway centerline
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, cy - 3);
    ctx.lineTo(width, cy - 3);
    ctx.moveTo(0, cy + 3);
    ctx.lineTo(width, cy + 3);
    ctx.stroke();

    // Subtle 5m and 10m radial reference arcs centered on deck origin
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 6]);
    for (const r of [5, 10]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * pxPerM, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function addSteelStrut(
  group: THREE.Group,
  p1: [number, number, number],
  p2: [number, number, number],
  thickness: number,
  mat: THREE.Material
) {
  const v1 = new THREE.Vector3(...p1);
  const v2 = new THREE.Vector3(...p2);
  const delta = new THREE.Vector3().subVectors(v2, v1);
  const len = delta.length();
  if (len < 1e-3) return;
  const geo = new THREE.BoxGeometry(thickness, len, thickness);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.addVectors(v1, v2).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  group.add(mesh);
}

/**
 * Builds a composite multi-part procedural highway steel bridge:
 * - 'on-deck': elevated roadway deck at y = 0 with asphalt lane markings, concrete Jersey barriers,
 *   underslung steel plate I-girders + concrete piers extending to river datum y = -8.5 m, plus optional
 *   overhead steel Warren through-truss superstructure rising to deckClearanceM.
 * - 'under-deck': overhead concrete deck + 4 steel plate I-girders at y = deckClearanceM with grounded piers at y = 0.
 */
function buildCompositeBridgeGroup(
  firePosition: FirePosition,
  deckClearanceM: number,
  showOverheadTruss: boolean,
  maxAnisotropy: number
): THREE.Group {
  const group = new THREE.Group();
  const spanLen = 46;
  const deckWidth = 12.6;
  const girderDepth = 1.45;
  const isOnDeck = firePosition === 'on-deck';

  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0xd8dee6,
    roughness: 0.86,
    metalness: 0.04,
    transparent: !isOnDeck,
    opacity: isOnDeck ? 1.0 : 0.52,
  });
  const barrierMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.84,
    metalness: 0.04,
    transparent: !isOnDeck,
    opacity: isOnDeck ? 1.0 : 0.55,
  });
  const pierConcreteMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.88,
    metalness: 0.03,
  });
  const steelGirderMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.36,
    metalness: 0.72,
  });
  const braceMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.42,
    metalness: 0.65,
  });
  const trussSteelMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.34,
    metalness: 0.74,
  });

  const slabThickness = 0.42;
  const girderBottomY = isOnDeck ? -(slabThickness + girderDepth) : Math.max(2.5, deckClearanceM);
  const deckSlabY = isOnDeck ? -slabThickness / 2 : girderBottomY + girderDepth + slabThickness / 2;
  const pierBaseY = isOnDeck ? -8.5 : 0.0;

  // 1. Concrete deck slab
  const deckGeo = new THREE.BoxGeometry(spanLen, slabThickness, deckWidth);
  const deckMesh = new THREE.Mesh(deckGeo, concreteMat);
  deckMesh.position.set(0, deckSlabY, 0);
  deckMesh.receiveShadow = true;
  group.add(deckMesh);

  // 1b. Procedural asphalt roadway markings directly on top of the deck in on-deck mode
  if (isOnDeck) {
    const roadTex = createRoadwayDeckTexture(maxAnisotropy);
    const roadGeo = new THREE.PlaneGeometry(spanLen, deckWidth - 0.92);
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTex,
      roughness: 0.9,
      metalness: 0.02,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.rotation.x = -Math.PI / 2;
    roadMesh.position.y = 0.004;
    roadMesh.receiveShadow = true;
    group.add(roadMesh);
  }

  // 2. Twin concrete edge barriers / parapets
  const barrierHeight = 0.92;
  const barrierGeo = new THREE.BoxGeometry(spanLen, barrierHeight, 0.46);
  const barrierCenterY = isOnDeck ? barrierHeight / 2 : deckSlabY + slabThickness / 2 + barrierHeight / 2;
  for (const side of [-1, 1]) {
    const barrier = new THREE.Mesh(barrierGeo, barrierMat);
    barrier.position.set(0, barrierCenterY, side * (deckWidth / 2 - 0.23));
    barrier.castShadow = isOnDeck;
    barrier.receiveShadow = true;
    group.add(barrier);
  }

  // 3. Four longitudinal welded steel plate I-girders (top flange, web, bottom flange)
  const girderZs = [-4.5, -1.5, 1.5, 4.5];
  const flangeGeo = new THREE.BoxGeometry(spanLen, 0.09, 0.55);
  const webGeo = new THREE.BoxGeometry(spanLen, girderDepth - 0.18, 0.08);
  for (const gz of girderZs) {
    const botFlange = new THREE.Mesh(flangeGeo, steelGirderMat);
    botFlange.position.set(0, girderBottomY + 0.045, gz);
    botFlange.castShadow = true;
    group.add(botFlange);

    const web = new THREE.Mesh(webGeo, steelGirderMat);
    web.position.set(0, girderBottomY + girderDepth / 2, gz);
    group.add(web);

    const topFlange = new THREE.Mesh(flangeGeo, steelGirderMat);
    topFlange.position.set(0, girderBottomY + girderDepth - 0.045, gz);
    group.add(topFlange);
  }

  // 4. Cross-frame steel diaphragms between girders
  const braceGeo = new THREE.BoxGeometry(0.14, girderDepth * 0.72, 9.0);
  for (const bx of [-14, -7, 0, 7, 14]) {
    const brace = new THREE.Mesh(braceGeo, braceMat);
    brace.position.set(bx, girderBottomY + girderDepth * 0.5, 0);
    group.add(brace);
  }

  // 5. Twin grounded concrete bridge piers + pier caps at X = +/-16 m
  const capHeight = 1.1;
  const capGeo = new THREE.BoxGeometry(1.6, capHeight, 11.4);
  const colTopY = girderBottomY - capHeight;
  const colHeight = Math.max(0.5, colTopY - pierBaseY);
  const colGeo = new THREE.CylinderGeometry(0.75, 0.88, colHeight, 20);
  const plinthGeo = new THREE.BoxGeometry(2.2, 0.35, 2.2);

  for (const px of [-16, 16]) {
    const cap = new THREE.Mesh(capGeo, pierConcreteMat);
    cap.position.set(px, girderBottomY - capHeight / 2, 0);
    cap.castShadow = true;
    cap.receiveShadow = true;
    group.add(cap);

    for (const pz of [-3.6, 3.6]) {
      const col = new THREE.Mesh(colGeo, pierConcreteMat);
      col.position.set(px, pierBaseY + colHeight / 2, pz);
      col.castShadow = true;
      col.receiveShadow = true;
      group.add(col);

      const plinth = new THREE.Mesh(plinthGeo, pierConcreteMat);
      plinth.position.set(px, pierBaseY + 0.175, pz);
      plinth.receiveShadow = true;
      group.add(plinth);
    }
  }

  // 6. Optional Overhead Steel Warren Through-Truss Superstructure (on-deck mode)
  if (isOnDeck && showOverheadTruss) {
    const trussH = Math.max(4.5, deckClearanceM);
    const trussZ = deckWidth / 2 + 0.08;
    const panelXs = [-21, -14, -7, 0, 7, 14, 21];

    // Top longitudinal chords
    const topChordGeo = new THREE.BoxGeometry(42.4, 0.36, 0.36);
    for (const side of [-1, 1]) {
      const chord = new THREE.Mesh(topChordGeo, trussSteelMat);
      chord.position.set(0, trussH, side * trussZ);
      chord.castShadow = true;
      group.add(chord);
    }

    // Vertical truss posts + overhead transverse portal beams
    const postGeo = new THREE.BoxGeometry(0.3, trussH, 0.3);
    const portalGeo = new THREE.BoxGeometry(0.3, 0.34, trussZ * 2);
    for (const px of panelXs) {
      for (const side of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, trussSteelMat);
        post.position.set(px, trussH / 2, side * trussZ);
        post.castShadow = true;
        group.add(post);
      }
      const portal = new THREE.Mesh(portalGeo, trussSteelMat);
      portal.position.set(px, trussH, 0);
      group.add(portal);
    }

    // Alternating Warren diagonal struts along both truss planes + overhead wind X-bracing
    for (let i = 0; i < panelXs.length - 1; i++) {
      const x0 = panelXs[i];
      const x1 = panelXs[i + 1];
      const riseRight = i % 2 === 0;
      for (const side of [-1, 1]) {
        const zPos = side * trussZ;
        if (riseRight) {
          addSteelStrut(group, [x0, 0.2, zPos], [x1, trussH, zPos], 0.24, trussSteelMat);
        } else {
          addSteelStrut(group, [x0, trussH, zPos], [x1, 0.2, zPos], 0.24, trussSteelMat);
        }
      }
      // Overhead lateral wind bracing diagonals
      addSteelStrut(group, [x0, trussH, -trussZ], [x1, trussH, trussZ], 0.16, braceMat);
      addSteelStrut(group, [x0, trussH, trussZ], [x1, trussH, -trussZ], 0.16, braceMat);
    }
  }

  return group;
}

export const Plume3DViewport: React.FC<Plume3DViewportProps> = ({
  windParams,
  fireParams,
  probe,
  simulation,
  tierMode,
  onTierModeChange,
  playheadIdx,
  onExportGridCsv,
}) => {
  const effective3DTier: ConcreteTier = tierMode === 'all' ? 'tier3' : tierMode;
  const activeTierSpec =
    TIER_3D_MODELS.find((t) => t.id === effective3DTier) ?? TIER_3D_MODELS[2];
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [statMode, setStatMode] = useState<GridStatMode>('live');
  const [showBridge, setShowBridge] = useState(true);
  const [showOverheadTruss, setShowOverheadTruss] = useState(true);
  const [showFlameCore, setShowFlameCore] = useState(true);
  const [hudCollapsed, setHudCollapsed] = useState(false);
  const [visibleContours, setVisibleContours] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const lvl of AST_CONTOUR_LEVELS) init[lvl.id] = lvl.defaultVisible;
    return init;
  });

  // Mutable scene object refs so React updates never tear down the WebGL context
  const sceneObjectsRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    isoMeshes: Record<string, THREE.Mesh>;
    flameMesh: THREE.Mesh;
    poolRingMesh: THREE.Mesh;
    poolGlowMesh: THREE.Mesh;
    groundMesh: THREE.Mesh;
    apronMesh: THREE.Mesh;
    probeGroup: THREE.Group;
    windArrow: THREE.ArrowHelper;
    bridgeHolder: THREE.Group;
    builtDeckClearance: number;
    builtFirePosition: FirePosition;
    builtOverheadTruss: boolean;
    maxAnisotropy: number;
    requestRender: () => void;
    transitionActive: boolean;
    transitionPos: THREE.Vector3;
    transitionTarget: THREE.Vector3;
  } | null>(null);

  const safeIdx = Math.min(simulation.timesSec.length - 1, Math.max(0, playheadIdx));
  const currentTimeSec = simulation.timesSec[safeIdx] ?? 0;
  const currentHrrMW = evaluateHrrMW(fireParams, currentTimeSec);
  const fuelSpec = getFuelSpec(fireParams.fuelTypeId);

  const activeWind = useMemo(() => {
    if (tierMode === 'tier1') {
      return {
        speedMs: simulation.tier1.optimalWindMs,
        dirDeg: simulation.tier1.optimalDirDeg,
      };
    }
    if (tierMode === 'tier2') {
      const w = simulation.tier2.sampleWind[safeIdx];
      return {
        speedMs: w?.speedMs ?? simulation.deckMeanWindMs,
        dirDeg: w?.dirDeg ?? windParams.prevailingDirDeg,
      };
    }
    if (tierMode === 'tier4') {
      const w = simulation.tier4.sampleWind[safeIdx];
      return {
        speedMs: w?.speedMs ?? simulation.deckMeanWindMs,
        dirDeg: w?.dirDeg ?? windParams.prevailingDirDeg,
      };
    }
    const w = simulation.tier3.sampleWind[safeIdx];
    return {
      speedMs: w?.speedMs ?? simulation.deckMeanWindMs,
      dirDeg: w?.dirDeg ?? windParams.prevailingDirDeg,
    };
  }, [tierMode, simulation, safeIdx, windParams.prevailingDirDeg]);

  const statSampleCount = Math.min(48, Math.max(24, simulation.ensembleCount));

  // Lazy-computed stationary 3D statistical ensemble bundle (zero overhead while in Live Animation mode)
  const statBundle = useMemo(() => {
    if (statMode === 'live') return null;
    return evaluateAstStatGrid3D(
      windParams,
      fireParams,
      tierMode,
      simulation.seed,
      statSampleCount
    );
  }, [statMode, windParams, fireParams, tierMode, simulation.seed, statSampleCount]);

  // Compute instantaneous 3D AST grid only when in Live Animation mode
  const liveGrid3d = useMemo<AstGrid3D | null>(() => {
    if (statMode !== 'live') return null;
    const hrrToUse = tierMode === 'tier1' ? fireParams.hrrMW : currentHrrMW;
    return evaluateAstGrid3D(
      windParams,
      fireParams,
      tierMode,
      hrrToUse,
      activeWind.speedMs,
      activeWind.dirDeg,
      { nx: 19, ny: 19, nz: 12 }
    );
  }, [statMode, windParams, fireParams, tierMode, currentHrrMW, activeWind.speedMs, activeWind.dirDeg]);

  // Stationary AstGrid3D view derived from statBundle (independent of playheadIdx ticks)
  const statGrid3d = useMemo<AstGrid3D | null>(() => {
    if (statMode === 'live' || !statBundle) return null;
    const values =
      statMode === 'mean'
        ? statBundle.mean
        : statMode === 'mean1s'
          ? statBundle.meanPlus1Sigma
          : statMode === 'mean2s'
            ? statBundle.meanPlus2Sigma
            : statBundle.p95;
    return {
      nx: statBundle.nx,
      ny: statBundle.ny,
      nz: statBundle.nz,
      xMin: statBundle.xMin,
      xMax: statBundle.xMax,
      yMin: statBundle.yMin,
      yMax: statBundle.yMax,
      zMin: statBundle.zMin,
      zMax: statBundle.zMax,
      values,
      flameHeightM: statBundle.flameHeightM,
      tiltDeg: statBundle.meanTiltDeg,
      windDirDeg: statBundle.prevailingDirDeg,
      windSpeedMs: statBundle.deckMeanWindMs,
    };
  }, [statMode, statBundle]);

  const grid3d: AstGrid3D = (statMode === 'live' ? liveGrid3d : statGrid3d)!;
  const liveFlickerPhase = statMode === 'live' ? playheadIdx : 0;
  const activeStatSpec = STAT_MODES.find((m) => m.id === statMode) ?? STAT_MODES[0];

  const metrics3d = useMemo(
    () => computeGrid3DMetrics(grid3d, fireParams.deckClearanceM, fireParams.fireOffsetYM),
    [grid3d, fireParams.deckClearanceM, fireParams.fireOffsetYM]
  );

  const handleExportStatGridCsv = () => {
    const bundle =
      statBundle ??
      evaluateAstStatGrid3D(
        windParams,
        fireParams,
        tierMode,
        simulation.seed,
        statSampleCount
      );
    const csv = buildStatisticalGridCsv(bundle);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pyrowind-3d-stat-ast-${fireParams.fuelTypeId}-${fireParams.hrrMW}MW-${tierMode}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // One-time WebGL & Three.js scene initialization
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = Math.max(320, container.clientWidth);
    const height = Math.max(320, container.clientHeight);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#F1F5F9');
    scene.fog = new THREE.Fog('#F1F5F9', 55, 130);

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.25, 250);
    camera.position.set(24, 16, 24);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const handleLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleRestored = () => setContextLost(false);
    renderer.domElement.addEventListener('webglcontextlost', handleLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleRestored);

    // Mandatory studio environment reflections (RoomEnvironment)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    // Balanced 3-point studio lighting rig
    const hemi = new THREE.HemisphereLight(0xe0f2fe, 0xcbd5e1, 0.9);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.45);
    keyLight.position.set(22, 34, 18);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.left = -26;
      keyLight.shadow.camera.right = 26;
      keyLight.shadow.camera.top = 26;
      keyLight.shadow.camera.bottom = -26;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xdbeafe, 0.55);
    rimLight.position.set(-22, 16, -20);
    scene.add(rimLight);

    // Procedural ground / river-bed grid plane (y = -8.5 m under elevated deck in on-deck mode, y = 0 in under-deck mode)
    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
    const groundTex = createGroundGridTexture(maxAnisotropy);
    const groundGeo = new THREE.PlaneGeometry(48, 48);
    const groundMat = new THREE.MeshStandardMaterial({
      map: groundTex,
      roughness: 0.92,
      metalness: 0.0,
    });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.rotation.x = -Math.PI / 2;
    groundMesh.position.y = fireParams.firePosition === 'on-deck' ? -8.5 : 0;
    groundMesh.receiveShadow = true;
    scene.add(groundMesh);

    // Extended surrounding ground/river apron so horizon fog blends seamlessly
    const apronGeo = new THREE.RingGeometry(24, 130, 48);
    const apronMat = new THREE.MeshStandardMaterial({
      color: fireParams.firePosition === 'on-deck' ? 0xdbeafe : 0xe2e8f0,
      roughness: 0.92,
      metalness: 0.04,
    });
    const apronMesh = new THREE.Mesh(apronGeo, apronMat);
    apronMesh.rotation.x = -Math.PI / 2;
    apronMesh.position.y = fireParams.firePosition === 'on-deck' ? -8.52 : -0.02;
    scene.add(apronMesh);

    // Bridge container
    const bridgeHolder = new THREE.Group();
    const initBridge = buildCompositeBridgeGroup(
      fireParams.firePosition,
      fireParams.deckClearanceM,
      showOverheadTruss,
      maxAnisotropy
    );
    bridgeHolder.add(initBridge);
    scene.add(bridgeHolder);

    // Fire pool base ring + glowing fuel surface (offset +0.03m to prevent Z-fighting)
    const poolRingGeo = new THREE.TorusGeometry(1, 0.08, 12, 48);
    const poolRingMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.55,
      metalness: 0.5,
    });
    const poolRingMesh = new THREE.Mesh(poolRingGeo, poolRingMat);
    poolRingMesh.rotation.x = Math.PI / 2;
    poolRingMesh.position.y = 0.06;
    scene.add(poolRingMesh);

    const poolGlowGeo = new THREE.CircleGeometry(1, 36);
    const poolGlowMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      emissive: 0xea580c,
      emissiveIntensity: 1.4,
      roughness: 0.4,
    });
    const poolGlowMesh = new THREE.Mesh(poolGlowGeo, poolGlowMat);
    poolGlowMesh.rotation.x = -Math.PI / 2;
    poolGlowMesh.position.y = 0.03;
    scene.add(poolGlowMesh);

    // Luminous flame-engulfed volumetric core (tapered paraboloid LatheGeometry)
    const lathePts: THREE.Vector2[] = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const r = Math.max(0.01, Math.pow(1 - f, 0.55) * (0.95 + 0.12 * Math.sin(f * Math.PI)));
      lathePts.push(new THREE.Vector2(r, f));
    }
    const flameGeo = new THREE.LatheGeometry(lathePts, 24);
    const flameMat = new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xf97316,
      emissiveIntensity: 1.85,
      roughness: 0.25,
      metalness: 0.0,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
    });
    const flameMesh = new THREE.Mesh(flameGeo, flameMat);
    flameMesh.renderOrder = 8;
    scene.add(flameMesh);

    // 6 Marching-Tetrahedra Iso-Contour Meshes (1000, 800, 600, 400, 200, 100 °C)
    const isoMeshes: Record<string, THREE.Mesh> = {};
    for (const lvl of AST_CONTOUR_LEVELS) {
      const geo = new THREE.BufferGeometry();
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(lvl.colorHex),
        emissive: new THREE.Color(lvl.colorHex),
        emissiveIntensity: lvl.thresholdC >= 800 ? 0.45 : lvl.thresholdC >= 600 ? 0.22 : 0.06,
        roughness: 0.35,
        metalness: 0.05,
        transparent: true,
        opacity: lvl.opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = lvl.renderOrder;
      mesh.frustumCulled = false;
      scene.add(mesh);
      isoMeshes[lvl.id] = mesh;
    }

    // Structural Target Probe 3D Marker + Vertical Drop Line
    const probeGroup = new THREE.Group();
    const probeSphere = new THREE.Mesh(
      new THREE.SphereGeometry(0.38, 18, 18),
      new THREE.MeshStandardMaterial({
        color: 0x2563eb,
        emissive: 0x1d4ed8,
        emissiveIntensity: 0.5,
        roughness: 0.2,
      })
    );
    probeGroup.add(probeSphere);

    const dropLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, -1, 0),
    ]);
    const dropLine = new THREE.Line(
      dropLineGeo,
      new THREE.LineBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.7 })
    );
    dropLine.name = 'probe-drop-line';
    probeGroup.add(dropLine);
    scene.add(probeGroup);

    // 3D Wind Direction Arrow
    const windArrow = new THREE.ArrowHelper(
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(-12, 11, 0),
      6,
      0x0284c7,
      1.3,
      0.75
    );
    scene.add(windArrow);

    // OrbitControls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(2, 5.5, 0);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2 - 0.03;
    controls.minDistance = 8;
    controls.maxDistance = 85;
    controls.update();

    // On-demand coalesced rendering loop with software-WebGL fenceSync guard
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;
    const clock = new THREE.Clock();

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const requestRender = () => {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        const dt = Math.min(0.1, clock.getDelta());
        const refObj = sceneObjectsRef.current;

        // Smooth camera preset damping
        if (refObj && refObj.transitionActive) {
          const lambda = 7.5;
          camera.position.x = THREE.MathUtils.damp(camera.position.x, refObj.transitionPos.x, lambda, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, refObj.transitionPos.y, lambda, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, refObj.transitionPos.z, lambda, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, refObj.transitionTarget.x, lambda, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, refObj.transitionTarget.y, lambda, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, refObj.transitionTarget.z, lambda, dt);

          const distPos = camera.position.distanceTo(refObj.transitionPos);
          const distTgt = controls.target.distanceTo(refObj.transitionTarget);
          if (distPos < 0.08 && distTgt < 0.08) {
            refObj.transitionActive = false;
          } else {
            renderDirty = true;
          }
        }

        const stillDamping = controls.update();
        if (stillDamping && controls.enableDamping) {
          renderDirty = true;
        }

        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty && !disposed) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };

    controls.addEventListener('start', () => {
      if (sceneObjectsRef.current) sceneObjectsRef.current.transitionActive = false;
    });
    controls.addEventListener('change', requestRender);

    const resizeObserver = new ResizeObserver(() => {
      if (!container || disposed) return;
      const w = Math.max(320, container.clientWidth);
      const h = Math.max(320, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    resizeObserver.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    sceneObjectsRef.current = {
      scene,
      camera,
      renderer,
      controls,
      isoMeshes,
      flameMesh,
      poolRingMesh,
      poolGlowMesh,
      groundMesh,
      apronMesh,
      probeGroup,
      windArrow,
      bridgeHolder,
      builtDeckClearance: fireParams.deckClearanceM,
      builtFirePosition: fireParams.firePosition,
      builtOverheadTruss: showOverheadTruss,
      maxAnisotropy,
      requestRender,
      transitionActive: false,
      transitionPos: new THREE.Vector3(24, 16, 24),
      transitionTarget: new THREE.Vector3(2, 5.5, 0),
    };

    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', handleLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleRestored);
      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
          const disposeMat = (mat: THREE.Material) => {
            const std = mat as THREE.MeshStandardMaterial;
            if (std.map && std.map !== groundTex) std.map.dispose();
            mat.dispose();
          };
          if (Array.isArray(m.material)) m.material.forEach(disposeMat);
          else disposeMat(m.material);
        }
      });
      groundTex.dispose();
      envTex.dispose();
      renderer.dispose();
      sceneObjectsRef.current = null;
    };
  }, []);

  // Sync dynamic 3D iso-surfaces, flame geometry, bridge placement/truss, probe marker, and wind arrow
  useEffect(() => {
    const refObj = sceneObjectsRef.current;
    if (!refObj) return;

    // 1. Rebuild bridge if firePosition, deck clearance, or overhead truss toggle changed
    const bridgeChanged =
      Math.abs(refObj.builtDeckClearance - fireParams.deckClearanceM) > 0.05 ||
      refObj.builtFirePosition !== fireParams.firePosition ||
      refObj.builtOverheadTruss !== showOverheadTruss;

    if (bridgeChanged) {
      while (refObj.bridgeHolder.children.length > 0) {
        const child = refObj.bridgeHolder.children[0];
        child.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            const m = o as THREE.Mesh;
            m.geometry.dispose();
            const disposeMat = (mat: THREE.Material) => {
              const std = mat as THREE.MeshStandardMaterial;
              if (std.map) std.map.dispose();
              mat.dispose();
            };
            if (Array.isArray(m.material)) m.material.forEach(disposeMat);
            else disposeMat(m.material);
          }
        });
        refObj.bridgeHolder.remove(child);
      }
      refObj.bridgeHolder.add(
        buildCompositeBridgeGroup(
          fireParams.firePosition,
          fireParams.deckClearanceM,
          showOverheadTruss,
          refObj.maxAnisotropy
        )
      );
      refObj.builtDeckClearance = fireParams.deckClearanceM;
      refObj.builtFirePosition = fireParams.firePosition;
      refObj.builtOverheadTruss = showOverheadTruss;

      const isOnDeck = fireParams.firePosition === 'on-deck';
      refObj.groundMesh.position.y = isOnDeck ? -8.5 : 0;
      refObj.apronMesh.position.y = isOnDeck ? -8.52 : -0.02;
      (refObj.apronMesh.material as THREE.MeshStandardMaterial).color.setHex(
        isOnDeck ? 0xdbeafe : 0xe2e8f0
      );
    }
    refObj.bridgeHolder.visible = showBridge;

    // 2. Pool diameter scaling & lateral lane placement (engineering Y -> Three.js -Z)
    const poolRadius = Math.max(0.5, fireParams.diameterM / 2);
    const fireZThree = -fireParams.fireOffsetYM;
    refObj.poolRingMesh.position.set(0, 0.06, fireZThree);
    refObj.poolRingMesh.scale.set(poolRadius, poolRadius, 1);
    refObj.poolGlowMesh.position.set(0, 0.03, fireZThree);
    refObj.poolGlowMesh.scale.set(poolRadius * 0.96, poolRadius * 0.96, 1);

    // 3. Tilted flame-engulfed core positioning (organic pulse only in Live Animation mode)
    const tiltRad = (grid3d.tiltDeg * Math.PI) / 180;
    const dirRad = (grid3d.windDirDeg * Math.PI) / 180;
    const flicker = statMode === 'live' ? 1 + 0.045 * Math.sin(liveFlickerPhase * 1.7) : 1.0;
    const Lf = Math.max(1.2, grid3d.flameHeightM * flicker);

    // Engineering vector (sinT*cosPhi, sinT*sinPhi, cosT) -> Three.js (x, z_up, -y)
    _dirVec.set(
      Math.sin(tiltRad) * Math.cos(dirRad),
      Math.cos(tiltRad),
      -Math.sin(tiltRad) * Math.sin(dirRad)
    ).normalize();

    refObj.flameMesh.position.set(0, 0, fireZThree);
    if (tierMode === 'tier1') {
      // Axisymmetric upright flame cone in Tier 1
      refObj.flameMesh.quaternion.identity();
      refObj.flameMesh.scale.set(poolRadius * 1.05, Lf * 0.92, poolRadius * 1.05);
    } else {
      _quat.setFromUnitVectors(_upVec, _dirVec);
      refObj.flameMesh.quaternion.copy(_quat);
      refObj.flameMesh.scale.set(poolRadius * 0.95, Lf * 0.92, poolRadius * 0.95);
    }
    refObj.flameMesh.visible = showFlameCore;

    // 4. Extract & upload Marching-Tetrahedra Iso-Surfaces for visible AST levels
    for (const lvl of AST_CONTOUR_LEVELS) {
      const mesh = refObj.isoMeshes[lvl.id];
      if (!mesh) continue;
      const isVisible = Boolean(visibleContours[lvl.id]);
      mesh.visible = isVisible;
      if (!isVisible) continue;

      const { positions, normals } = extractIsoSurfaceMarchingTetrahedra(grid3d, lvl.thresholdC);
      const oldGeo = mesh.geometry;
      const nextGeo = new THREE.BufferGeometry();
      if (positions.length > 0) {
        nextGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        nextGeo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      }
      mesh.geometry = nextGeo;
      oldGeo.dispose();
    }

    // 5. Update 3D Probe Marker & drop line to deck/ground datum y = 0
    refObj.probeGroup.position.set(probe.x, probe.z, -probe.y);
    const dropLine = refObj.probeGroup.getObjectByName('probe-drop-line') as THREE.Line | undefined;
    if (dropLine) {
      const posAttr = dropLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      posAttr.setXYZ(1, 0, -probe.z, 0);
      posAttr.needsUpdate = true;
    }

    // 6. Update 3D Wind Direction Arrow (locks to prevailing deck wind in stationary statistical modes)
    if (tierMode === 'tier1') {
      refObj.windArrow.visible = false;
    } else {
      refObj.windArrow.visible = true;
      const wx = Math.cos(dirRad);
      const wz = -Math.sin(dirRad);
      const arrowLen = Math.max(2.5, Math.min(11, 2 + grid3d.windSpeedMs * 0.8));
      refObj.windArrow.position.set(
        -wx * 13,
        fireParams.firePosition === 'on-deck'
          ? Math.max(5.5, fireParams.deckClearanceM * 0.72)
          : Math.max(8, fireParams.deckClearanceM + 3.5),
        fireZThree - wz * 13
      );
      refObj.windArrow.setDirection(_dirVec.set(wx, 0, wz).normalize());
      refObj.windArrow.setLength(arrowLen, 1.4, 0.8);
    }

    refObj.requestRender();
  }, [
    grid3d,
    statMode,
    fireParams.firePosition,
    fireParams.fireOffsetYM,
    fireParams.deckClearanceM,
    fireParams.diameterM,
    probe.x,
    probe.y,
    probe.z,
    showBridge,
    showOverheadTruss,
    showFlameCore,
    visibleContours,
    tierMode,
    liveFlickerPhase,
  ]);

  const handleCameraPreset = (presetId: CameraPresetId) => {
    const refObj = sceneObjectsRef.current;
    if (!refObj) return;
    if (presetId === 'underdeck' && fireParams.firePosition === 'on-deck') {
      _targetCamPos.set(21, 3.8, 4.8);
      _targetControlsLook.set(0, 3.6, 0);
    } else {
      const preset = CAMERA_PRESETS[presetId];
      _targetCamPos.set(...preset.pos);
      _targetControlsLook.set(...preset.target);
    }
    refObj.transitionPos.copy(_targetCamPos);
    refObj.transitionTarget.copy(_targetControlsLook);
    refObj.transitionActive = true;
    refObj.requestRender();
  };

  const toggleContour = (id: string) => {
    setVisibleContours((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Live 3D Telemetry Header */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-slate-200 pb-2.5 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
          <span>
            Fuel: <strong className="font-sans text-slate-900">{fuelSpec.shortName}</strong>
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            D = <strong className="text-slate-900">{fireParams.diameterM.toFixed(1)}</strong> m
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            L_f = <strong className="text-slate-900">{grid3d.flameHeightM.toFixed(1)}</strong> m
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            {statMode === 'live' ? 'U(t)' : 'U_deck'} ={' '}
            <strong className="text-slate-900">{grid3d.windSpeedMs.toFixed(1)}</strong> m/s ·{' '}
            <strong className="text-slate-900">{grid3d.windDirDeg.toFixed(0)}°</strong>
          </span>
          <span aria-hidden="true" className="text-slate-300">/</span>
          <span>
            {fireParams.firePosition === 'on-deck' ? 'Overhead Peak' : 'Deck Soffit Peak'} (z ={' '}
            {fireParams.deckClearanceM.toFixed(1)}m):{' '}
            <strong className="text-red-700">{metrics3d.deckSoffitPeakAstC.toFixed(0)} °C</strong>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportStatGridCsv}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            Export 3D Stats CSV
          </button>
          <button
            type="button"
            onClick={onExportGridCsv}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            Export 4D Time CSV
          </button>
        </div>
      </div>

      {/* 3D Model & Statistical Field Mode Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {/* Explicit 3D Tier Model Selector */}
          <div className="inline-flex flex-wrap items-center rounded border border-slate-200 bg-slate-100 p-0.5">
            {TIER_3D_MODELS.map((m) => {
              const active = effective3DTier === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onTierModeChange(m.id)}
                  className={`rounded-xs px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {/* 3D Statistical Field Mode Selector */}
          <div className="inline-flex flex-wrap items-center rounded border border-slate-200 bg-slate-100 p-0.5">
            {STAT_MODES.map((m) => {
              const active = statMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setStatMode(m.id)}
                  className={`rounded-xs px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="text-[11px] text-slate-500">
          Substrate-independent AST (ε = 0.70)
          {statMode !== 'live' && statBundle && (
            <span className="font-mono text-slate-700 tabular-nums">
              {' '}· N = {statBundle.sampleCount}
            </span>
          )}
        </div>
      </div>

      {/* 3D WebGL Viewport with Collapsible Bottom Dock */}
      <div className="relative h-[470px] w-full overflow-hidden rounded-md border border-slate-200 bg-slate-100">
        <div ref={mountRef} className="h-full w-full" />

        {contextLost && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-100/95 p-6 text-center">
            <div className="max-w-sm space-y-2">
              <p className="text-sm font-semibold text-slate-900">WebGL context interrupted</p>
              <p className="text-xs text-slate-600">
                Switch to Split View (2D Plan & Elevation) in the toolbar above to continue inspecting the thermal field.
              </p>
            </div>
          </div>
        )}

        {/* Minimal Top-Left Spec Readout (no backdrop-blur over WebGL) */}
        <div className="pointer-events-none absolute top-3 left-3 z-10 rounded border border-slate-200 bg-white/94 px-3 py-2 text-[11px] text-slate-700">
          <div className="font-semibold text-slate-900">
            {activeTierSpec.fullName} · {activeStatSpec.label}
          </div>
          <div className="mt-0.5 font-mono text-slate-500 tabular-nums">
            {fireParams.firePosition === 'on-deck' ? 'On-Deck' : 'Under-Deck'} (Y_fire ={' '}
            {fireParams.fireOffsetYM >= 0 ? '+' : ''}
            {fireParams.fireOffsetYM.toFixed(1)} m) ·{' '}
            {statMode === 'live' ? (
              <>
                t = {(currentTimeSec / 60).toFixed(1)} min · Q ={' '}
                {(tierMode === 'tier1' ? fireParams.hrrMW : currentHrrMW).toFixed(1)} MW
              </>
            ) : (
              <>
                Stationary ensemble (N = {statBundle?.sampleCount ?? statSampleCount}) · Peak Q ={' '}
                {fireParams.hrrMW.toFixed(0)} MW
              </>
            )}
          </div>
          {statMode === 'mean2s' && statBundle && statBundle.capped2SigmaNodes > 0 && (
            <div className="mt-0.5 font-mono text-[10px] font-medium text-amber-700 tabular-nums">
              {statBundle.capped2SigmaNodes.toLocaleString()} plume-fringe nodes capped at Tier 1 physical bound
            </div>
          )}
        </div>

        {/* Collapsible Unified Bottom Control Dock */}
        <div className="absolute bottom-3 left-1/2 z-10 flex w-[min(900px,96%)] -translate-x-1/2 flex-col items-center">
          <button
            type="button"
            onClick={() => setHudCollapsed((c) => !c)}
            className="mb-1 rounded border border-slate-200 bg-white/95 px-3 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            {hudCollapsed ? 'Show 3D Contour & Camera Controls' : 'Hide 3D Controls'}
          </button>

          {!hudCollapsed && (
            <div className="w-full space-y-2 rounded-md border border-slate-200 bg-white/95 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {/* Iso-Contour Level Toggles */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <label className="flex cursor-pointer items-center gap-1.5 font-medium text-slate-800 whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={showFlameCore}
                      onChange={(e) => setShowFlameCore(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span className="inline-block h-2.5 w-2.5 rounded-xs bg-orange-500" />
                    Flame
                  </label>

                  {AST_CONTOUR_LEVELS.map((lvl) => (
                    <label
                      key={lvl.id}
                      className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-slate-700 whitespace-nowrap"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(visibleContours[lvl.id])}
                        onChange={() => toggleContour(lvl.id)}
                        className="rounded border-slate-300"
                      />
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-xs border border-slate-300"
                        style={{ backgroundColor: lvl.colorHex }}
                      />
                      {lvl.label}
                    </label>
                  ))}

                  <label className="flex cursor-pointer items-center gap-1.5 border-l border-slate-200 pl-3 font-medium text-slate-700 whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={showBridge}
                      onChange={(e) => setShowBridge(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Bridge
                  </label>

                  {fireParams.firePosition === 'on-deck' && showBridge && (
                    <label className="flex cursor-pointer items-center gap-1.5 font-medium text-slate-700 whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={showOverheadTruss}
                        onChange={(e) => setShowOverheadTruss(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      Truss
                    </label>
                  )}
                </div>

                {/* Smooth Camera Presets */}
                <div className="flex items-center gap-1">
                  {(Object.keys(CAMERA_PRESETS) as CameraPresetId[]).map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => handleCameraPreset(pid)}
                      className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                    >
                      {pid === 'underdeck' && fireParams.firePosition === 'on-deck'
                        ? 'Roadway View'
                        : CAMERA_PRESETS[pid].label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 3D Grid Volumetric Contour Summary Table */}
      <div className="grid grid-cols-2 gap-2.5 rounded-md border border-slate-200 bg-white px-4 py-3 font-mono text-xs tabular-nums sm:grid-cols-4 lg:grid-cols-8">
        {AST_CONTOUR_LEVELS.map((lvl) => (
          <div key={lvl.id}>
            <div className="flex items-center gap-1.5 font-sans text-[11px] text-slate-500">
              <span
                className="inline-block h-2 w-2 rounded-xs border border-slate-300"
                style={{ backgroundColor: lvl.colorHex }}
              />
              ≥ {lvl.label}
            </div>
            <div className="mt-0.5 text-sm font-semibold text-slate-900">
              {metrics3d.volumesM3[lvl.id].toFixed(0)}
              <span className="ml-1 text-[10px] font-normal text-slate-400">m³</span>
            </div>
          </div>
        ))}
        <div>
          <div className="font-sans text-[11px] text-slate-500">600 °C Reach</div>
          <div className="mt-0.5 text-sm font-semibold text-orange-700">
            {metrics3d.maxReach600M.toFixed(1)}
            <span className="ml-1 text-[10px] font-normal text-slate-400">m</span>
          </div>
        </div>
        <div>
          <div className="font-sans text-[11px] text-slate-500">200 °C Reach</div>
          <div className="mt-0.5 text-sm font-semibold text-sky-700">
            {metrics3d.maxReach200M.toFixed(1)}
            <span className="ml-1 text-[10px] font-normal text-slate-400">m</span>
          </div>
        </div>
      </div>
    </div>
  );
};
