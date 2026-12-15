import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '4mb' }));

const ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

interface StreetViewFetchParams {
  lat: number;
  lng: number;
  panoId?: string;
  heading: number;
  pitch: number;
  fov: number;
  apiKey: string;
}

function buildStreetViewUrl(params: StreetViewFetchParams, usePano: boolean): string {
  const url = new URL('https://maps.googleapis.com/maps/api/streetview');
  url.searchParams.append('size', '640x480');
  if (usePano && params.panoId && params.panoId.trim().length > 0) {
    url.searchParams.append('pano', params.panoId.trim());
  } else {
    url.searchParams.append('location', `${params.lat.toFixed(6)},${params.lng.toFixed(6)}`);
    url.searchParams.append('radius', '120');
    url.searchParams.append('source', 'outdoor');
  }
  const heading = ((Number(params.heading) % 360) + 360) % 360;
  const pitch = Math.max(-90, Math.min(90, Number(params.pitch) || 0));
  const fov = Math.max(15, Math.min(120, Number(params.fov) || 90));
  url.searchParams.append('heading', heading.toFixed(1));
  url.searchParams.append('pitch', pitch.toFixed(1));
  url.searchParams.append('fov', fov.toFixed(1));
  url.searchParams.append('return_error_code', 'true');
  url.searchParams.append('key', params.apiKey);
  url.searchParams.append('solution_id', ATTRIBUTION_ID);
  return url.toString();
}

async function fetchStreetViewFrame(
  params: StreetViewFetchParams
): Promise<{ ok: true; base64: string; mimeType: string } | { ok: false; status: number; message: string; quotaExceeded?: boolean }> {
  const tryUrl = async (usePano: boolean) => {
    const url = buildStreetViewUrl(params, usePano);
    return fetch(url, {
      headers: {
        'X-Goog-Maps-Solution-ID': ATTRIBUTION_ID,
      },
    });
  };

  let res = await tryUrl(Boolean(params.panoId));
  if (res.status === 404 && params.panoId) {
    res = await tryUrl(false);
  }

  if (res.status === 429) {
    return {
      ok: false,
      status: 429,
      message: 'Google Maps Street View quota reached.',
      quotaExceeded: true,
    };
  }

  if (res.status === 404) {
    return {
      ok: false,
      status: 404,
      message:
        'No Google Street View imagery is available at this exact coordinate. Click directly on the bridge roadway or approach on the map.',
    };
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const isQuota =
      res.status === 403 &&
      (errText.toLowerCase().includes('quota') || errText.toLowerCase().includes('exceeded'));
    return {
      ok: false,
      status: isQuota ? 429 : res.status,
      message: isQuota
        ? 'Google Maps Street View quota reached.'
        : `Street View Static API returned HTTP ${res.status}.`,
      quotaExceeded: isQuota,
    };
  }

  const contentType = res.headers.get('content-type') || 'image/jpeg';
  if (!contentType.startsWith('image/')) {
    return {
      ok: false,
      status: 502,
      message: 'Unexpected response from Street View Static API.',
    };
  }

  const arrayBuffer = await res.arrayBuffer();
  const base64 = Buffer.from(arrayBuffer).toString('base64');
  return { ok: true, base64, mimeType: contentType };
}

const BRIDGE_INSPECTION_SCHEMA = {
  type: 'object',
  properties: {
    bridgeType: {
      type: 'string',
      description:
        'Concise structural bridge classification (e.g., "Steel Through-Truss", "Composite Steel Plate I-Girder", "Steel Box Girder", "Reinforced Concrete Slab / Box Girder", "Cable-Stayed / Suspension", "Steel Arch", or "Non-Bridge / Unclear View").',
    },
    viewPerspective: {
      type: 'string',
      enum: ['on-deck', 'under-deck', 'approach', 'side-elevation', 'non-bridge'],
      description: 'Camera vantage point relative to the bridge structure.',
    },
    recommendedArchetype: {
      type: 'string',
      enum: ['truss', 'igirder', 'boxgirder'],
      description:
        'Closest PyroWind AST thermal steel archetype: "truss" (light slender chords/cables/bracing Am/V~180), "igirder" (plate girders/diaphragms/decks Am/V~95), or "boxgirder" (heavy box plates/massive concrete-steel piers Am/V~45).',
    },
    recommendedFirePosition: {
      type: 'string',
      enum: ['on-deck', 'under-deck'],
      description: 'Recommended fire placement based on the inspected view and structural exposure.',
    },
    estimatedLanes: {
      type: 'integer',
      description: 'Estimated total traffic lanes across the bridge deck (1 to 10).',
    },
    estimatedDeckWidthM: {
      type: 'number',
      description: 'Estimated total roadway deck width between barriers in meters (6 to 36).',
    },
    estimatedClearanceM: {
      type: 'number',
      description:
        'Estimated vertical clearance in meters (overhead truss/portal height above deck for on-deck views, or soffit clearance above ground/roadway for under-deck views; range 4 to 16).',
    },
    estimatedDeckElevationM: {
      type: 'number',
      description:
        'Estimated elevation of the bridge deck above water or surrounding terrain in meters (range 4 to 60) for log-law wind profile.',
    },
    estimatedRoughnessZ0: {
      type: 'number',
      description:
        'Estimated aerodynamic surface roughness length z0 in meters (0.01 open harbor/water, 0.03 open river, 0.15 suburban, 0.45 dense urban).',
    },
    hasOverheadStructure: {
      type: 'boolean',
      description: 'True if overhead steel trusses, portals, arch ribs, stay cables, or sign gantries span above the traffic lanes.',
    },
    confidence: {
      type: 'string',
      enum: ['High', 'Medium', 'Low'],
      description: 'Visual confidence of structural identification from this Street View angle.',
    },
    fireRiskSummary: {
      type: 'string',
      description:
        'Concise 2-3 sentence structural fire engineering assessment highlighting the most vulnerable bridge elements visible in this frame.',
    },
    detectedElements: {
      type: 'array',
      description: 'List of 4 to 8 specific structural, barrier, utility, and safety elements visible in the Street View imagery.',
      items: {
        type: 'object',
        properties: {
          element: {
            type: 'string',
            description: 'Specific element name (e.g., "Overhead Steel Warren Truss Chords", "Concrete Jersey Median Barrier", "Roadway Light Poles & Conduit", "Steel Plate Girder Soffit", "Pedestrian Sidewalk & Guardrail").',
          },
          material: {
            type: 'string',
            enum: ['Steel', 'Concrete', 'Composite', 'Asphalt', 'Cable/Polymer', 'Other'],
          },
          fireVulnerability: {
            type: 'string',
            enum: ['Critical', 'High', 'Moderate', 'Low'],
          },
          screeningThresholdC: {
            type: 'number',
            description:
              'Practical AST damage/safety threshold in Celsius (80 Public, 150 Firefighters, 200 Elastomeric Bearings, 280 Electrical Cables, 380 Stay Cables / Concrete Spalling, 500 Unprotected Steel Yield, 600 Critical Steel).',
          },
          estimatedDistanceM: {
            type: 'number',
            description: 'Approximate distance in meters from an adjacent traffic-lane fire center to this element.',
          },
          visualEvidence: {
            type: 'string',
            description: 'Short factual note describing what is visible in the Street View image.',
          },
        },
        required: [
          'element',
          'material',
          'fireVulnerability',
          'screeningThresholdC',
          'estimatedDistanceM',
          'visualEvidence',
        ],
      },
    },
  },
  required: [
    'bridgeType',
    'viewPerspective',
    'recommendedArchetype',
    'recommendedFirePosition',
    'estimatedLanes',
    'estimatedDeckWidthM',
    'estimatedClearanceM',
    'estimatedDeckElevationM',
    'estimatedRoughnessZ0',
    'hasOverheadStructure',
    'confidence',
    'fireRiskSummary',
    'detectedElements',
  ],
};

app.post('/api/bridge-inspect', async (req, res) => {
  try {
    const {
      lat,
      lng,
      panoId,
      heading = 0,
      pitch = 0,
      fov = 90,
      bridgeName = '',
      includeOverheadLook = false,
    } = req.body ?? {};

    const numLat = Number(lat);
    const numLng = Number(lng);
    if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
      return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
    }

    const mapsApiKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY;
    if (!mapsApiKey) {
      return res.status(503).json({ error: 'Google Maps API key is not configured on the server.' });
    }

    const ai = getGeminiClient();
    if (!ai) {
      return res.status(503).json({
        error: 'Gemini API key is not configured. Check Settings > Secrets to verify GEMINI_API_KEY.',
      });
    }

    const primaryHeading = ((Number(heading) % 360) + 360) % 360;
    const primaryPitch = Math.max(-90, Math.min(90, Number(pitch) || 0));
    const primaryFov = Math.max(20, Math.min(120, Number(fov) || 90));

    const primaryFrame = await fetchStreetViewFrame({
      lat: numLat,
      lng: numLng,
      panoId: typeof panoId === 'string' ? panoId : undefined,
      heading: primaryHeading,
      pitch: primaryPitch,
      fov: primaryFov,
      apiKey: mapsApiKey,
    });

    if (!primaryFrame.ok) {
      return res.status(primaryFrame.status).json({
        error: primaryFrame.message,
        code: primaryFrame.quotaExceeded ? 'RESOURCE_EXHAUSTED' : 'STREET_VIEW_UNAVAILABLE',
      });
    }

    const capturedImages: Array<{
      label: string;
      dataUrl: string;
      heading: number;
      pitch: number;
      fov: number;
      base64: string;
      mimeType: string;
    }> = [
      {
        label: 'Primary View',
        dataUrl: `data:${primaryFrame.mimeType};base64,${primaryFrame.base64}`,
        heading: primaryHeading,
        pitch: primaryPitch,
        fov: primaryFov,
        base64: primaryFrame.base64,
        mimeType: primaryFrame.mimeType,
      },
    ];

    if (includeOverheadLook && primaryPitch < 15) {
      const overheadPitch = Math.min(35, primaryPitch + 24);
      const overheadFrame = await fetchStreetViewFrame({
        lat: numLat,
        lng: numLng,
        panoId: typeof panoId === 'string' ? panoId : undefined,
        heading: primaryHeading,
        pitch: overheadPitch,
        fov: Math.min(100, primaryFov),
        apiKey: mapsApiKey,
      });
      if (overheadFrame.ok) {
        capturedImages.push({
          label: 'Overhead Sweep (+24°)',
          dataUrl: `data:${overheadFrame.mimeType};base64,${overheadFrame.base64}`,
          heading: primaryHeading,
          pitch: overheadPitch,
          fov: Math.min(100, primaryFov),
          base64: overheadFrame.base64,
          mimeType: overheadFrame.mimeType,
        });
      }
    }

    const inputBlocks = [
      ...capturedImages.map((img) => ({
        type: 'image' as const,
        mime_type: img.mimeType,
        data: img.base64,
      })),
      {
        type: 'text' as const,
        text:
          `Inspect the Google Street View image(s) captured at coordinates (${numLat.toFixed(5)}, ${numLng.toFixed(5)})` +
          (bridgeName ? ` near "${String(bridgeName).slice(0, 120)}"` : '') +
          ` at compass heading ${primaryHeading.toFixed(0)}°, pitch ${primaryPitch.toFixed(0)}°, FOV ${primaryFov.toFixed(0)}°.\n` +
          'Identify all visible bridge structural, barrier, deck, overhead, substructure, cable, utility, and pedestrian elements for a bridge-fire Adiabatic Surface Temperature (AST) screening study. ' +
          'Estimate realistic engineering dimensions (lanes, deck width, clearance height, deck elevation above water/ground, aerodynamic roughness z0) strictly from visual cues in the image(s). ' +
          'If no bridge structure is clearly visible, set viewPerspective to "non-bridge" and confidence to "Low" while still noting what roadway/structural elements are visible.',
      },
    ];

    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      store: false,
      system_instruction:
        'You are a senior bridge structural fire engineer performing rapid visual reconnaissance from Google Street View imagery. ' +
        'Be rigorous, factual, and grounded only in visible evidence. Do not invent hidden structural members that cannot be inferred from the frame. ' +
        'Return strictly valid JSON matching the requested schema.',
      input: inputBlocks,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: BRIDGE_INSPECTION_SCHEMA,
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      return res.status(502).json({ error: 'Gemini returned an empty bridge inspection response.' });
    }

    const inspection = JSON.parse(rawText);

    return res.json({
      inspection,
      capturedImages: capturedImages.map(({ label, dataUrl, heading: h, pitch: p, fov: f }) => ({
        label,
        dataUrl,
        heading: h,
        pitch: p,
        fov: f,
      })),
      analyzedAtIso: new Date().toISOString(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to inspect bridge Street View imagery.';
    const status = message.includes('429') || message.includes('RESOURCE_EXHAUSTED') ? 429 : 500;
    return res.status(status).json({ error: message });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PyroWind AST server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
