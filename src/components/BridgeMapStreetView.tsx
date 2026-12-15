import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  APILoadingStatus,
  APIProvider,
  AdvancedMarker,
  Map as GoogleMap,
  Pin,
  useApiIsLoaded,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import type { MapMouseEvent } from '@vis.gl/react-google-maps';
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  CloudDownload,
  Compass,
  Crosshair,
  Eye,
  Loader2,
  MapPin,
  RotateCw,
  Search,
} from 'lucide-react';
import { LOCATION_PRESETS, STEEL_ARCHETYPES } from '../engine/presets';
import type {
  BridgeElementFinding,
  BridgeInspectionResult,
  FireParams,
  ProbeLocation,
  WindParams,
} from '../engine/types';
import { fetchLocationWindClimatology } from '../engine/windModel';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '';
const MAPS_ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';
const MAPS_LIBRARIES: Array<'marker' | 'places' | 'streetView'> = [
  'marker',
  'places',
  'streetView',
];

interface PlaceSearchCandidate {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
}

interface StreetViewPovState {
  panoId: string;
  lat: number;
  lng: number;
  heading: number;
  pitch: number;
  zoom: number;
  description: string;
}

export interface BridgeMapStreetViewProps {
  windParams: WindParams;
  fireParams: FireParams;
  inspection: BridgeInspectionResult | null;
  onInspectionChange: (next: BridgeInspectionResult | null) => void;
  onApplyBridgeToSimulator: (payload: {
    windPatch: Partial<WindParams>;
    firePatch: Partial<FireParams>;
    probePatch?: Partial<ProbeLocation>;
    switchToSimulator: boolean;
  }) => void;
}

function zoomToFov(zoom: number): number {
  const z = Number.isFinite(zoom) ? zoom : 1;
  const fov = 180 / Math.pow(2, Math.max(0.5, z));
  return Math.max(25, Math.min(110, fov));
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('QuotaExceeded') ||
    msg.includes('429')
  );
}

interface MapWorkspaceInnerProps {
  windParams: WindParams;
  fireParams: FireParams;
  inspection: BridgeInspectionResult | null;
  onInspectionChange: (next: BridgeInspectionResult | null) => void;
  onApplyBridgeToSimulator: BridgeMapStreetViewProps['onApplyBridgeToSimulator'];
}

const MapWorkspaceInner: React.FC<MapWorkspaceInnerProps> = ({
  windParams,
  fireParams,
  inspection,
  onInspectionChange,
  onApplyBridgeToSimulator,
}) => {
  const isLoaded = useApiIsLoaded();
  const loadingStatus = useApiLoadingStatus();
  const map = useMap('bridge-inspector-map');
  const placesLib = useMapsLibrary('places');
  const streetViewLib = useMapsLibrary('streetView');

  const [selectedLat, setSelectedLat] = useState<number>(windParams.latitude);
  const [selectedLng, setSelectedLng] = useState<number>(windParams.longitude);
  const [selectedName, setSelectedName] = useState<string>(windParams.locationLabel);
  const [mapTypeId, setMapTypeId] = useState<'hybrid' | 'satellite' | 'roadmap'>('hybrid');

  // Bridge Place Search (Places API New - Place.searchByText)
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchingPlaces, setSearchingPlaces] = useState<boolean>(false);
  const [searchResults, setSearchResults] = useState<PlaceSearchCandidate[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Street View Panorama refs & telemetry
  const panoContainerRef = useRef<HTMLDivElement | null>(null);
  const panoInstanceRef = useRef<google.maps.StreetViewPanorama | null>(null);
  const svServiceRef = useRef<google.maps.StreetViewService | null>(null);
  const lastLookupKeyRef = useRef<string | null>(null);

  const [svStatus, setSvStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [svError, setSvError] = useState<string | null>(null);
  const [svPov, setSvPov] = useState<StreetViewPovState>({
    panoId: '',
    lat: windParams.latitude,
    lng: windParams.longitude,
    heading: 0,
    pitch: 0,
    zoom: 1,
    description: '',
  });

  // Vision inspection state
  const [includeOverheadLook, setIncludeOverheadLook] = useState<boolean>(false);
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [applyingWithWind, setApplyingWithWind] = useState<boolean>(false);
  const [applyFeedback, setApplyFeedback] = useState<string | null>(null);

  // Sync external preset/coordinate changes into map state
  const lastPropCoordsRef = useRef<string>(
    `${windParams.latitude.toFixed(5)},${windParams.longitude.toFixed(5)}`
  );
  useEffect(() => {
    const incomingKey = `${windParams.latitude.toFixed(5)},${windParams.longitude.toFixed(5)}`;
    if (incomingKey !== lastPropCoordsRef.current) {
      lastPropCoordsRef.current = incomingKey;
      setSelectedLat(windParams.latitude);
      setSelectedLng(windParams.longitude);
      setSelectedName(windParams.locationLabel);
      if (map) {
        map.panTo({ lat: windParams.latitude, lng: windParams.longitude });
      }
    }
  }, [windParams.latitude, windParams.longitude, windParams.locationLabel, map]);

  // Initialize interactive StreetViewPanorama once streetView library and DOM container are ready
  useEffect(() => {
    if (!streetViewLib || !panoContainerRef.current) return;
    if (panoInstanceRef.current) return;

    const pano = new streetViewLib.StreetViewPanorama(panoContainerRef.current, {
      pov: { heading: 0, pitch: 2 },
      zoom: 1,
      visible: true,
      addressControl: true,
      linksControl: true,
      panControl: true,
      zoomControl: true,
      fullscreenControl: true,
      enableCloseButton: false,
      motionTracking: false,
      motionTrackingControl: false,
    });

    panoInstanceRef.current = pano;
    svServiceRef.current = new streetViewLib.StreetViewService();

    const syncPov = () => {
      const pos = pano.getPosition();
      const pov = pano.getPov();
      const loc = pano.getLocation();
      setSvPov({
        panoId: pano.getPano() || '',
        lat: pos ? pos.lat() : selectedLat,
        lng: pos ? pos.lng() : selectedLng,
        heading: Number.isFinite(pov?.heading) ? ((pov.heading % 360) + 360) % 360 : 0,
        pitch: Number.isFinite(pov?.pitch) ? pov.pitch : 0,
        zoom: Number.isFinite(pano.getZoom()) ? pano.getZoom() : 1,
        description: loc?.description || loc?.shortDescription || '',
      });
    };

    const listeners: google.maps.MapsEventListener[] = [
      pano.addListener('pano_changed', syncPov),
      pano.addListener('position_changed', syncPov),
      pano.addListener('pov_changed', syncPov),
      pano.addListener('zoom_changed', syncPov),
    ];

    return () => {
      listeners.forEach((l) => l.remove());
      panoInstanceRef.current = null;
      svServiceRef.current = null;
    };
  }, [streetViewLib]);

  // Link the interactive map's Pegman control to the split Street View panorama
  useEffect(() => {
    if (map && panoInstanceRef.current) {
      map.setStreetView(panoInstanceRef.current);
    }
  }, [map, streetViewLib]);

  // Query nearest Street View panorama when the selected bridge coordinate changes
  useEffect(() => {
    if (!streetViewLib || !svServiceRef.current || !panoInstanceRef.current) return;
    const lookupKey = `${selectedLat.toFixed(5)},${selectedLng.toFixed(5)}`;
    if (lastLookupKeyRef.current === lookupKey) return;
    lastLookupKeyRef.current = lookupKey;

    let cancelled = false;
    setSvStatus('loading');
    setSvError(null);

    svServiceRef.current
      .getPanorama({
        location: { lat: selectedLat, lng: selectedLng },
        radius: 150,
        preference: streetViewLib.StreetViewPreference.NEAREST,
        source: streetViewLib.StreetViewSource.OUTDOOR,
      })
      .then(({ data }) => {
        if (cancelled) return;
        const pano = panoInstanceRef.current;
        const loc = data?.location;
        if (pano && loc?.pano) {
          pano.setPano(loc.pano);
          pano.setPov({ heading: pano.getPov().heading || 0, pitch: 2 });
          pano.setVisible(true);
          const pos = loc.latLng;
          setSvPov((prev) => ({
            ...prev,
            panoId: loc.pano,
            lat: pos ? pos.lat() : selectedLat,
            lng: pos ? pos.lng() : selectedLng,
            description: loc.description || loc.shortDescription || '',
          }));
          setSvStatus('ready');
        } else {
          setSvStatus('unavailable');
          setSvError('No outdoor Street View panorama found within 150 m of this pin.');
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setSvStatus('unavailable');
        setSvError(
          'No outdoor Street View panorama found within 150 m. Click directly on the bridge roadway or approach ramp on the map.'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [selectedLat, selectedLng, streetViewLib]);

  const selectCoordinates = useCallback(
    (lat: number, lng: number, label: string, zoomLevel?: number) => {
      setSelectedLat(lat);
      setSelectedLng(lng);
      setSelectedName(label);
      setAnalyzeError(null);
      setApplyFeedback(null);
      if (map) {
        map.panTo({ lat, lng });
        if (zoomLevel !== undefined) {
          map.setZoom(zoomLevel);
        }
      }
    },
    [map]
  );

  const handleMapClick = useCallback(
    (ev: MapMouseEvent) => {
      const latLng = ev.detail.latLng;
      if (!latLng) return;
      selectCoordinates(
        latLng.lat,
        latLng.lng,
        `Bridge Pin (${latLng.lat.toFixed(4)}, ${latLng.lng.toFixed(4)})`
      );
    },
    [selectCoordinates]
  );

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const query = searchQuery.trim();
    if (!query || !placesLib) return;

    setSearchingPlaces(true);
    setSearchError(null);
    setSearchResults([]);

    try {
      const { places } = await placesLib.Place.searchByText({
        textQuery: query,
        fields: ['displayName', 'location', 'formattedAddress'],
        maxResultCount: 5,
        language: 'en',
      });

      const mapped: PlaceSearchCandidate[] = (places ?? [])
        .filter((p) => Boolean(p.location))
        .map((p, idx) => ({
          id: p.id || `place-${idx}`,
          name: p.displayName || query,
          address: p.formattedAddress || '',
          lat: p.location!.lat(),
          lng: p.location!.lng(),
        }));

      if (mapped.length === 0) {
        setSearchError('No matching bridge or crossing found. Try adding the city or highway name.');
      } else {
        setSearchResults(mapped);
        const first = mapped[0];
        selectCoordinates(first.lat, first.lng, first.name, 17);
      }
    } catch (err) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      setSearchError(
        err instanceof Error ? err.message : 'Unable to search places. Check network or API quota.'
      );
    } finally {
      setSearchingPlaces(false);
    }
  };

  const adjustPanoPov = (nextHeading: number, nextPitch: number) => {
    const pano = panoInstanceRef.current;
    if (!pano) return;
    pano.setPov({
      heading: ((nextHeading % 360) + 360) % 360,
      pitch: Math.max(-85, Math.min(85, nextPitch)),
    });
  };

  const handleAnalyzeStreetView = async () => {
    setAnalyzing(true);
    setAnalyzeError(null);
    setApplyFeedback(null);

    const pano = panoInstanceRef.current;
    const currentPos = pano?.getPosition();
    const currentPov = pano?.getPov();
    const currentZoom = pano?.getZoom() ?? svPov.zoom;

    const targetLat = currentPos ? currentPos.lat() : selectedLat;
    const targetLng = currentPos ? currentPos.lng() : selectedLng;
    const targetPanoId = pano?.getPano() || svPov.panoId || undefined;
    const targetHeading = Number.isFinite(currentPov?.heading) ? currentPov!.heading : svPov.heading;
    const targetPitch = Number.isFinite(currentPov?.pitch) ? currentPov!.pitch : svPov.pitch;
    const targetFov = zoomToFov(currentZoom);

    try {
      const response = await fetch('/api/bridge-inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lat: targetLat,
          lng: targetLng,
          panoId: targetPanoId,
          heading: targetHeading,
          pitch: targetPitch,
          fov: targetFov,
          bridgeName: svPov.description || selectedName,
          includeOverheadLook,
        }),
      });

      const payload = await response.json().catch(() => ({}));

      if (response.status === 429 || payload?.code === 'RESOURCE_EXHAUSTED') {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }

      if (!response.ok) {
        throw new Error(payload?.error || `Bridge inspection failed (HTTP ${response.status}).`);
      }

      const result: BridgeInspectionResult = {
        ...payload.inspection,
        capturedImages: payload.capturedImages ?? [],
        analyzedAtIso: payload.analyzedAtIso ?? new Date().toISOString(),
        inspectedLat: targetLat,
        inspectedLng: targetLng,
        inspectedName: selectedName || svPov.description || 'Inspected Bridge',
      };

      onInspectionChange(result);
    } catch (err) {
      setAnalyzeError(
        err instanceof Error ? err.message : 'Unable to analyze Street View imagery.'
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const applyInspection = async (fetchWind: boolean, switchToSimulator: boolean) => {
    if (!inspection) return;
    setApplyFeedback(null);

    const clampedClearance = Math.max(3, Math.min(16, Number(inspection.estimatedClearanceM) || 7));
    const clampedDeckHeight = Math.max(
      3,
      Math.min(60, Number(inspection.estimatedDeckElevationM) || windParams.deckHeightM)
    );
    const clampedRoughness = Math.max(
      0.01,
      Math.min(1.0, Number(inspection.estimatedRoughnessZ0) || windParams.roughnessZ0)
    );
    const laneOffset = inspection.estimatedLanes >= 4 ? 2.6 : 0.0;

    let windPatch: Partial<WindParams> = {
      locationId: 'custom-streetview',
      locationLabel: `${inspection.inspectedName} (${inspection.bridgeType})`,
      latitude: Number(inspection.inspectedLat.toFixed(5)),
      longitude: Number(inspection.inspectedLng.toFixed(5)),
      deckHeightM: Math.round(clampedDeckHeight),
      roughnessZ0: Number(clampedRoughness.toFixed(2)),
    };

    if (fetchWind) {
      setApplyingWithWind(true);
      try {
        const summary = await fetchLocationWindClimatology(
          inspection.inspectedLat,
          inspection.inspectedLng
        );
        windPatch = {
          ...windPatch,
          meanWind10m: summary.meanWind10m,
          turbulenceIntensity: summary.turbulenceIntensity,
          prevailingDirDeg: summary.prevailingDirDeg,
          dirMeanderStdDeg: summary.dirMeanderStdDeg,
          ambientTempC: summary.ambientTempC,
        };
      } catch {
        // Keep existing meteorological parameters if Open-Meteo is unreachable
      } finally {
        setApplyingWithWind(false);
      }
    }

    const firePatch: Partial<FireParams> = {
      firePosition: inspection.recommendedFirePosition,
      fireOffsetYM: laneOffset,
      deckClearanceM: Number(clampedClearance.toFixed(1)),
      enableSoffitCeilingJet: inspection.recommendedFirePosition === 'under-deck',
    };

    const probeZ = Math.max(
      1.5,
      Math.min(15.5, inspection.hasOverheadStructure ? clampedClearance : clampedClearance * 0.85)
    );

    onApplyBridgeToSimulator({
      windPatch,
      firePatch,
      probePatch: {
        z: Number(probeZ.toFixed(1)),
      },
      switchToSimulator,
    });

    if (!switchToSimulator) {
      setApplyFeedback(
        `Applied ${inspection.bridgeType} geometry (${inspection.recommendedFirePosition}, clearance ${clampedClearance.toFixed(1)} m, deck elev. ${Math.round(clampedDeckHeight)} m) to simulator.`
      );
    }
  };

  const handleTargetElementProbe = (el: BridgeElementFinding) => {
    const dist = Math.max(1.0, Math.min(16.0, Number(el.estimatedDistanceM) || 4.5));
    const isOverhead =
      el.element.toLowerCase().includes('truss') ||
      el.element.toLowerCase().includes('chord') ||
      el.element.toLowerCase().includes('portal') ||
      el.element.toLowerCase().includes('cable') ||
      el.element.toLowerCase().includes('soffit') ||
      el.element.toLowerCase().includes('girder');
    const targetZ = isOverhead
      ? Math.max(2.0, Math.min(15.0, inspection?.estimatedClearanceM ?? fireParams.deckClearanceM))
      : 1.5;

    onApplyBridgeToSimulator({
      windPatch: {},
      firePatch: {},
      probePatch: {
        x: Number(dist.toFixed(1)),
        y: Number(fireParams.fireOffsetYM.toFixed(1)),
        z: Number(targetZ.toFixed(1)),
      },
      switchToSimulator: true,
    });
  };

  const recommendedArchSpec = inspection
    ? STEEL_ARCHETYPES.find((a) => a.id === inspection.recommendedArchetype) ?? STEEL_ARCHETYPES[1]
    : null;

  if (loadingStatus === APILoadingStatus.FAILED || loadingStatus === APILoadingStatus.AUTH_FAILURE) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-xs text-red-900">
          Unable to load Google Maps JavaScript API. Check your network connection or API quota and reload.
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      {/* Header & Bridge Search Toolbar */}
      <div className="rounded-md border border-slate-200 bg-white p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="text-sm font-semibold text-slate-900">
              Bridge Site Map & Google Street View Element Inspector
            </h1>
            <p className="mt-0.5 text-xs text-slate-500">
              Locate any bridge on the map, position the 360° Street View camera onto the deck or substructure, and extract visible structural elements directly into the fire simulator.
            </p>
          </div>

          <form onSubmit={handleSearchSubmit} className="flex w-full max-w-md items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search any bridge (e.g., Jacques Cartier Bridge, Montreal)"
                className="w-full rounded-md border border-slate-300 bg-white py-2 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={searchingPlaces || !placesLib || !searchQuery.trim()}
              className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {searchingPlaces ? 'Searching...' : 'Locate'}
            </button>
          </form>
        </div>

        {/* Search candidates dropdown list */}
        {searchError && (
          <p className="mt-2 text-xs text-red-700">{searchError}</p>
        )}
        {searchResults.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5">
            <span className="text-[11px] font-medium text-slate-500">Matches:</span>
            {searchResults.map((cand) => (
              <button
                key={cand.id}
                type="button"
                onClick={() => {
                  selectCoordinates(cand.lat, cand.lng, cand.name, 17);
                  setSearchResults([]);
                }}
                className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-left text-xs text-slate-800 transition-colors hover:border-blue-400 hover:bg-blue-50"
              >
                <span className="font-medium">{cand.name}</span>
                {cand.address && (
                  <span className="ml-1.5 text-[11px] text-slate-500">{cand.address}</span>
                )}
              </button>
            ))}
          </div>
        )}

        {/* Quick Preset Bridge Shortcuts & Map Type Toggle */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-medium text-slate-500">Preset Crossings:</span>
            {LOCATION_PRESETS.filter((p) => p.id !== 'near-calm-baseline').map((preset) => {
              const isSelected =
                Math.abs(selectedLat - preset.latitude) < 0.002 &&
                Math.abs(selectedLng - preset.longitude) < 0.002;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    selectCoordinates(preset.latitude, preset.longitude, preset.name, 17)
                  }
                  className={`rounded border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    isSelected
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {preset.name.replace(/^Ottawa — /, '')}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-0.5 text-xs">
            {(
              [
                { id: 'hybrid', label: 'Hybrid' },
                { id: 'satellite', label: 'Satellite' },
                { id: 'roadmap', label: 'Roadmap' },
              ] as const
            ).map((mt) => (
              <button
                key={mt.id}
                type="button"
                onClick={() => setMapTypeId(mt.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  mapTypeId === mt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {mt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Synchronized Split View: Interactive Map + 360° Google Street View */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Left Pane: Google Map */}
        <section className="overflow-hidden rounded-md border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              <MapPin className="h-3.5 w-3.5 text-blue-600" />
              <span>Bridge Site Map (Click Bridge Deck or Drag Pegman)</span>
            </div>
            <span className="font-mono text-[11px] text-slate-600 tabular-nums">
              {selectedLat.toFixed(5)}°N, {selectedLng.toFixed(5)}°E
            </span>
          </div>

          <div className="relative h-[440px] w-full bg-slate-100">
            {!isLoaded && (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                Loading Google Maps...
              </div>
            )}
            <GoogleMap
              id="bridge-inspector-map"
              mapId="DEMO_MAP_ID"
              defaultCenter={{ lat: selectedLat, lng: selectedLng }}
              defaultZoom={17}
              mapTypeId={mapTypeId}
              gestureHandling="greedy"
              streetViewControl={true}
              fullscreenControl={true}
              mapTypeControl={false}
              internalUsageAttributionIds={[MAPS_ATTRIBUTION_ID]}
              onClick={handleMapClick}
              style={{ width: '100%', height: '100%' }}
            >
              <AdvancedMarker
                position={{ lat: selectedLat, lng: selectedLng }}
                title={selectedName}
              >
                <Pin
                  background="#dc2626"
                  borderColor="#991b1b"
                  glyphColor="#ffffff"
                  scale={1.1}
                />
              </AdvancedMarker>

              {svStatus === 'ready' &&
                (Math.abs(svPov.lat - selectedLat) > 0.00005 ||
                  Math.abs(svPov.lng - selectedLng) > 0.00005) && (
                  <AdvancedMarker
                    position={{ lat: svPov.lat, lng: svPov.lng }}
                    title="Active Street View Camera"
                  >
                    <Pin
                      background="#2563eb"
                      borderColor="#1d4ed8"
                      glyphColor="#ffffff"
                      scale={0.85}
                    />
                  </AdvancedMarker>
                )}
            </GoogleMap>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-[11px] text-slate-600">
            <span>
              Red pin: inspection target · Blue pin: Street View camera · Click any span or approach to jump
            </span>
            <button
              type="button"
              onClick={() => {
                onApplyBridgeToSimulator({
                  windPatch: {
                    locationId: 'custom-map',
                    locationLabel: selectedName,
                    latitude: Number(selectedLat.toFixed(5)),
                    longitude: Number(selectedLng.toFixed(5)),
                  },
                  firePatch: {},
                  switchToSimulator: false,
                });
                setApplyFeedback(
                  `Updated active simulator coordinates to ${selectedLat.toFixed(4)}°N, ${selectedLng.toFixed(4)}°E.`
                );
              }}
              className="font-medium text-blue-600 hover:text-blue-800 whitespace-nowrap"
            >
              Sync Coordinates Only
            </button>
          </div>
        </section>

        {/* Right Pane: Interactive Google Street View Panorama */}
        <section className="overflow-hidden rounded-md border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              <Eye className="h-3.5 w-3.5 text-blue-600" />
              <span>Interactive Google Street View</span>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11px] text-slate-600 tabular-nums">
              <span>HDG {svPov.heading.toFixed(0)}°</span>
              <span>PITCH {svPov.pitch >= 0 ? '+' : ''}{svPov.pitch.toFixed(0)}°</span>
              <span>FOV {zoomToFov(svPov.zoom).toFixed(0)}°</span>
            </div>
          </div>

          <div className="relative h-[440px] min-h-[240px] w-full bg-slate-900">
            <div ref={panoContainerRef} className="h-full w-full" />

            {svStatus === 'loading' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-900/60 text-xs text-white">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Locating nearest bridge Street View panorama...
              </div>
            )}

            {svStatus === 'unavailable' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/85 p-6 text-center text-xs text-slate-200">
                <Compass className="mb-2 h-6 w-6 text-amber-400" />
                <p className="max-w-sm font-medium text-white">
                  {svError || 'No Street View imagery at this pin.'}
                </p>
                <p className="mt-1.5 max-w-sm text-[11px] text-slate-400">
                  Tip: Click directly on the roadway deck, approach ramp, or an adjacent riverbank road on the map to snap into Street View.
                </p>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => adjustPanoPov(svPov.heading, 0)}
                className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                Deck Level (0°)
              </button>
              <button
                type="button"
                onClick={() => adjustPanoPov(svPov.heading, 24)}
                className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                Overhead Truss (+24°)
              </button>
              <button
                type="button"
                onClick={() => adjustPanoPov(svPov.heading, -14)}
                className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                Lanes & Curb (−14°)
              </button>
              <button
                type="button"
                onClick={() => adjustPanoPov(svPov.heading + 90, svPov.pitch)}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                <RotateCw className="h-3 w-3" />
                Turn 90°
              </button>
            </div>
            {svPov.description && (
              <span className="truncate text-slate-500 max-w-[200px]" title={svPov.description}>
                {svPov.description}
              </span>
            )}
          </div>
        </section>
      </div>

      {/* Inspection Action Bar */}
      <div className="flex flex-col gap-3 rounded-md border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={handleAnalyzeStreetView}
            disabled={analyzing || svStatus === 'unavailable'}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
          >
            {analyzing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Camera className="h-4 w-4" />
            )}
            {analyzing
              ? 'Identifying Bridge Elements from Street View...'
              : 'Identify Bridge Elements from Current Street View'}
          </button>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={includeOverheadLook}
              onChange={(e) => setIncludeOverheadLook(e.target.checked)}
              className="rounded border-slate-300"
            />
            Include +24° overhead sweep (trusses / stay cables)
          </label>
        </div>

        {inspection && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void applyInspection(false, true)}
              disabled={applyingWithWind}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
            >
              Apply Bridge & Open Simulator
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void applyInspection(true, true)}
              disabled={applyingWithWind}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap"
            >
              {applyingWithWind ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
              ) : (
                <CloudDownload className="h-3.5 w-3.5 text-blue-600" />
              )}
              Apply + Fetch ERA5 Wind
            </button>
          </div>
        )}
      </div>

      {analyzeError && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {analyzeError}
        </div>
      )}

      {applyFeedback && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
          <span>{applyFeedback}</span>
        </div>
      )}

      {/* Detected Bridge Elements & Structural Parameters Panel */}
      {inspection ? (
        <div className="space-y-4">
          {/* Summary Grid: Captured Imagery + Extracted Geometry */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Captured Street View Frame(s) */}
            <div className="rounded-md border border-slate-200 bg-white p-4 lg:col-span-5">
              <div className="mb-2.5 flex items-baseline justify-between">
                <h2 className="text-xs font-semibold text-slate-900">
                  Analyzed Street View Frame{inspection.capturedImages.length > 1 ? 's' : ''}
                </h2>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {inspection.inspectedLat.toFixed(4)}°N, {inspection.inspectedLng.toFixed(4)}°E
                </span>
              </div>

              <div
                className={`grid gap-2 ${
                  inspection.capturedImages.length > 1 ? 'grid-cols-2' : 'grid-cols-1'
                }`}
              >
                {inspection.capturedImages.map((img, idx) => (
                  <figure
                    key={`${img.label}-${idx}`}
                    className="overflow-hidden rounded border border-slate-200 bg-slate-950"
                  >
                    <img
                      src={img.dataUrl}
                      alt={`Google Street View ${img.label} of ${inspection.inspectedName}`}
                      className="h-48 w-full object-cover"
                    />
                    <figcaption className="flex items-center justify-between bg-slate-50 px-2.5 py-1.5 font-mono text-[10px] text-slate-600 tabular-nums">
                      <span className="font-sans font-medium text-slate-800">{img.label}</span>
                      <span>
                        HDG {img.heading.toFixed(0)}° · P {img.pitch >= 0 ? '+' : ''}
                        {img.pitch.toFixed(0)}°
                      </span>
                    </figcaption>
                  </figure>
                ))}
              </div>
            </div>

            {/* Extracted Structural Parameters */}
            <div className="flex flex-col justify-between rounded-md border border-slate-200 bg-white p-4 lg:col-span-7">
              <div>
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <div>
                    <div className="text-[11px] font-medium text-slate-500">
                      Identified Bridge Typology
                    </div>
                    <h2 className="text-base font-bold text-slate-900">
                      {inspection.bridgeType}
                    </h2>
                  </div>
                  <div className="text-right font-mono text-xs text-slate-600 tabular-nums">
                    <div>
                      Confidence:{' '}
                      <span
                        className={
                          inspection.confidence === 'High'
                            ? 'font-semibold text-emerald-700'
                            : inspection.confidence === 'Medium'
                              ? 'font-semibold text-amber-700'
                              : 'font-semibold text-red-700'
                        }
                      >
                        {inspection.confidence}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Vantage: {inspection.viewPerspective}
                    </div>
                  </div>
                </div>

                {/* Quantitative Structural Estimates */}
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="text-[11px] text-slate-500">Steel Archetype Match</div>
                    <div className="mt-0.5 text-xs font-semibold text-slate-900">
                      {recommendedArchSpec?.shortName}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                      Am/V = {recommendedArchSpec?.sectionFactor} m⁻¹
                    </div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="text-[11px] text-slate-500">Recommended Placement</div>
                    <div className="mt-0.5 text-xs font-semibold text-slate-900">
                      {inspection.recommendedFirePosition === 'on-deck'
                        ? 'On Bridge Deck'
                        : 'Under Bridge Deck'}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                      Overhead: {inspection.hasOverheadStructure ? 'Yes' : 'Open Sky'}
                    </div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="text-[11px] text-slate-500">Roadway Cross-Section</div>
                    <div className="mt-0.5 font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {inspection.estimatedLanes} lanes · {inspection.estimatedDeckWidthM.toFixed(1)} m
                    </div>
                    <div className="text-[11px] text-slate-500">Est. barrier-to-barrier</div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="text-[11px] text-slate-500">
                      {inspection.recommendedFirePosition === 'on-deck'
                        ? 'Est. Overhead Clearance'
                        : 'Est. Soffit Clearance'}
                    </div>
                    <div className="mt-0.5 font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {inspection.estimatedClearanceM.toFixed(1)} m
                    </div>
                    <div className="text-[11px] text-slate-500">Maps to deckClearanceM</div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="text-[11px] text-slate-500">Est. Deck Elevation</div>
                    <div className="mt-0.5 font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {inspection.estimatedDeckElevationM.toFixed(0)} m
                    </div>
                    <div className="text-[11px] text-slate-500">Log-law wind height</div>
                  </div>

                  <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="text-[11px] text-slate-500">Est. Terrain Roughness</div>
                    <div className="mt-0.5 font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      z₀ = {inspection.estimatedRoughnessZ0.toFixed(2)} m
                    </div>
                    <div className="text-[11px] text-slate-500">Aerodynamic fetch</div>
                  </div>
                </div>
              </div>

              <div className="mt-3 rounded border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs leading-relaxed text-slate-700">
                <span className="font-semibold text-slate-900">Fire Exposure Assessment: </span>
                {inspection.fireRiskSummary}
              </div>
            </div>
          </div>

          {/* Detected Bridge Elements Table */}
          <div className="overflow-hidden rounded-md border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
              <div>
                <h3 className="text-xs font-semibold text-slate-900">
                  Detected Bridge Elements & Practical AST Screening Thresholds
                </h3>
                <p className="text-[11px] text-slate-500">
                  Visual inventory extracted from the captured Street View frame. Click “Inspect in Simulator” to position the AST probe at that element’s estimated offset.
                </p>
              </div>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {inspection.detectedElements.length} elements detected
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-white text-[11px] font-semibold text-slate-500">
                    <th className="px-4 py-2.5">Bridge Element</th>
                    <th className="px-3 py-2.5">Material</th>
                    <th className="px-3 py-2.5">Vulnerability</th>
                    <th className="px-3 py-2.5 text-right">AST Threshold</th>
                    <th className="px-3 py-2.5 text-right">Est. Distance</th>
                    <th className="px-3 py-2.5">Visual Evidence</th>
                    <th className="px-4 py-2.5 text-right">Simulator Probe</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inspection.detectedElements.map((el, idx) => (
                    <tr key={`${el.element}-${idx}`} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium text-slate-900">{el.element}</td>
                      <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">{el.material}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            el.fireVulnerability === 'Critical'
                              ? 'text-red-700'
                              : el.fireVulnerability === 'High'
                                ? 'text-amber-700'
                                : el.fireVulnerability === 'Moderate'
                                  ? 'text-blue-700'
                                  : 'text-slate-600'
                          }`}
                        >
                          {el.fireVulnerability}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-medium text-slate-900 tabular-nums whitespace-nowrap">
                        {el.screeningThresholdC.toFixed(0)} °C
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-700 tabular-nums whitespace-nowrap">
                        {el.estimatedDistanceM.toFixed(1)} m
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">{el.visualEvidence}</td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleTargetElementProbe(el)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-500 hover:text-blue-700"
                        >
                          <Crosshair className="h-3 w-3" />
                          Inspect Probe
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-slate-200 bg-white p-6 text-center text-xs text-slate-600">
          <p className="font-medium text-slate-900">
            Ready to inspect bridge elements from Google Street View
          </p>
          <p className="mt-1 text-slate-500">
            Pan or aim the Street View camera above toward the bridge deck, overhead trusses, stay cables, or under-deck girders, then click{' '}
            <span className="font-medium text-slate-800">
              Identify Bridge Elements from Current Street View
            </span>
            .
          </p>
        </div>
      )}
    </div>
  );
};

export const BridgeMapStreetView: React.FC<BridgeMapStreetViewProps> = (props) => {
  if (!MAPS_API_KEY) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          Google Maps Platform API key is not available in this environment. Enable Google Maps Platform to view interactive maps and Street View.
        </div>
      </div>
    );
  }

  return (
    <APIProvider
      apiKey={MAPS_API_KEY}
      language="en"
      region="CA"
      libraries={MAPS_LIBRARIES}
    >
      <MapWorkspaceInner {...props} />
    </APIProvider>
  );
};
