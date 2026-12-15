import React, { useState } from 'react';
import { CloudDownload, MapPin, Pause, Play, RefreshCw } from 'lucide-react';
import {
  BRIDGE_LANE_OPTIONS,
  derivePoolDiameterM,
  FIRE_PRESETS,
  FUEL_SPECS,
  getFuelSpec,
  LOCATION_PRESETS,
} from '../engine/presets';
import type {
  FireParams,
  FirePosition,
  FuelTypeId,
  ProbeLocation,
  WindParams,
} from '../engine/types';
import { fetchLocationWindClimatology } from '../engine/windModel';

interface ControlSidebarProps {
  windParams: WindParams;
  onWindParamsChange: (next: WindParams) => void;
  fireParams: FireParams;
  onFireParamsChange: (next: FireParams) => void;
  probe: ProbeLocation;
  onProbeChange: (next: ProbeLocation) => void;
  ensembleCount: number;
  onEnsembleCountChange: (count: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onReseed: () => void;
  deckMeanWindMs: number;
  onOpenMapTab: () => void;
}

interface SliderFieldProps {
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  onChange: (val: number) => void;
}

const SliderField: React.FC<SliderFieldProps> = ({
  label,
  value,
  unit,
  min,
  max,
  step,
  decimals = 1,
  onChange,
}) => (
  <div className="space-y-1">
    <div className="flex items-baseline justify-between text-xs">
      <label className="text-slate-600">{label}</label>
      <span className="font-mono font-medium text-slate-900 tabular-nums">
        {value.toFixed(decimals)}
        <span className="ml-1 text-[11px] font-normal text-slate-400">{unit}</span>
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="h-1.5 w-full cursor-pointer rounded-sm bg-slate-200"
    />
  </div>
);

export const ControlSidebar: React.FC<ControlSidebarProps> = ({
  windParams,
  onWindParamsChange,
  fireParams,
  onFireParamsChange,
  probe,
  onProbeChange,
  ensembleCount,
  onEnsembleCountChange,
  isPlaying,
  onTogglePlay,
  onReseed,
  deckMeanWindMs,
  onOpenMapTab,
}) => {
  const [fetchingClimate, setFetchingClimate] = useState(false);
  const [climateMessage, setClimateMessage] = useState<string | null>(null);
  const [climateError, setClimateError] = useState<string | null>(null);

  const handlePresetSelect = (presetId: string) => {
    const preset = LOCATION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setClimateMessage(null);
    setClimateError(null);
    onWindParamsChange({
      ...windParams,
      locationId: preset.id,
      locationLabel: preset.name,
      latitude: preset.latitude,
      longitude: preset.longitude,
      deckHeightM: preset.deckHeightM,
      roughnessZ0: preset.roughnessZ0,
      meanWind10m: preset.meanWind10m,
      turbulenceIntensity: preset.turbulenceIntensity,
      prevailingDirDeg: preset.prevailingDirDeg,
      dirMeanderStdDeg: preset.dirMeanderStdDeg,
      ambientTempC: preset.ambientTempC,
    });
  };

  const handleFirePresetSelect = (presetId: string) => {
    const preset = FIRE_PRESETS.find((f) => f.id === presetId);
    if (!preset) return;
    onFireParamsChange({
      presetId: preset.id,
      ...preset.params,
      firePosition: fireParams.firePosition,
      fireOffsetYM: fireParams.fireOffsetYM,
    });
  };

  const handleFirePositionChange = (pos: FirePosition) => {
    onFireParamsChange({
      ...fireParams,
      firePosition: pos,
      enableSoffitCeilingJet: pos === 'under-deck' ? fireParams.enableSoffitCeilingJet : false,
    });
  };

  const handleFuelTypeChange = (fuelId: FuelTypeId) => {
    const fuel = getFuelSpec(fuelId);
    const derivedD = derivePoolDiameterM(fireParams.hrrMW, fuelId);
    onFireParamsChange({
      ...fireParams,
      fuelTypeId: fuelId,
      radiativeFraction: fuel.radiativeFraction,
      diameterM: fireParams.overrideDiameter ? fireParams.diameterM : derivedD,
    });
  };

  const handleHrrChange = (newHrr: number) => {
    const derivedD = derivePoolDiameterM(newHrr, fireParams.fuelTypeId);
    onFireParamsChange({
      ...fireParams,
      hrrMW: newHrr,
      diameterM: fireParams.overrideDiameter ? fireParams.diameterM : derivedD,
    });
  };

  const activeFuel = getFuelSpec(fireParams.fuelTypeId);
  const poolAreaM2 = (Math.PI * fireParams.diameterM * fireParams.diameterM) / 4;

  const handleFetchClimatology = async () => {
    setFetchingClimate(true);
    setClimateError(null);
    setClimateMessage(null);
    try {
      const summary = await fetchLocationWindClimatology(windParams.latitude, windParams.longitude);
      onWindParamsChange({
        ...windParams,
        meanWind10m: summary.meanWind10m,
        turbulenceIntensity: summary.turbulenceIntensity,
        prevailingDirDeg: summary.prevailingDirDeg,
        dirMeanderStdDeg: summary.dirMeanderStdDeg,
        ambientTempC: summary.ambientTempC,
      });
      setClimateMessage(
        `Loaded ${summary.sampleHours} hourly ERA5 records (${summary.dateRangeLabel}).`
      );
    } catch (err) {
      setClimateError(
        err instanceof Error ? err.message : 'Unable to reach Open-Meteo archive service.'
      );
    } finally {
      setFetchingClimate(false);
    }
  };

  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-white lg:w-[332px] lg:border-r lg:border-b-0">
      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {/* Section 1: Location & Site Climate */}
        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-xs font-semibold text-slate-900">1. Location & Wind Climate</h2>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
              U_deck {deckMeanWindMs.toFixed(1)} m/s
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] text-slate-500" htmlFor="location-preset">
              Bridge / Site Preset
            </label>
            <select
              id="location-preset"
              value={windParams.locationId}
              onChange={(e) => handlePresetSelect(e.target.value)}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              {!LOCATION_PRESETS.some((p) => p.id === windParams.locationId) && (
                <option value={windParams.locationId}>{windParams.locationLabel}</option>
              )}
              {LOCATION_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={onOpenMapTab}
            className="flex w-full items-center justify-center gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs font-medium text-blue-800 transition-colors hover:bg-blue-100/80"
          >
            <MapPin className="h-3.5 w-3.5 text-blue-600" />
            Inspect Bridge on Map & Street View
          </button>

          {/* Coordinates + Historical ERA5 Fetch */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-slate-500" htmlFor="lat-input">
                Latitude (°N)
              </label>
              <input
                id="lat-input"
                type="number"
                step="0.01"
                value={windParams.latitude}
                onChange={(e) =>
                  onWindParamsChange({
                    ...windParams,
                    latitude: Number(e.target.value) || 0,
                  })
                }
                className="mt-0.5 w-full rounded-md border border-slate-200 px-2 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500" htmlFor="lon-input">
                Longitude (°E)
              </label>
              <input
                id="lon-input"
                type="number"
                step="0.01"
                value={windParams.longitude}
                onChange={(e) =>
                  onWindParamsChange({
                    ...windParams,
                    longitude: Number(e.target.value) || 0,
                  })
                }
                className="mt-0.5 w-full rounded-md border border-slate-200 px-2 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleFetchClimatology}
            disabled={fetchingClimate}
            className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-60"
          >
            <CloudDownload className="h-3.5 w-3.5 text-blue-600" />
            {fetchingClimate ? 'Fetching 90-day ERA5 wind...' : 'Fetch Historical Wind for Coordinates'}
          </button>

          {climateMessage && (
            <p className="text-[11px] leading-snug text-emerald-700">{climateMessage}</p>
          )}
          {climateError && (
            <p className="text-[11px] leading-snug text-red-700">{climateError}</p>
          )}

          <div className="space-y-3 pt-1">
            <SliderField
              label="Ref. Mean Wind U₁₀"
              value={windParams.meanWind10m}
              unit="m/s"
              min={0}
              max={16}
              step={0.2}
              onChange={(v) => onWindParamsChange({ ...windParams, meanWind10m: v })}
            />
            <SliderField
              label="Turbulence Intensity I_u"
              value={windParams.turbulenceIntensity}
              unit=""
              min={0.05}
              max={0.35}
              step={0.01}
              decimals={2}
              onChange={(v) => onWindParamsChange({ ...windParams, turbulenceIntensity: v })}
            />
            <SliderField
              label="Prevailing Azimuth φ₀"
              value={windParams.prevailingDirDeg}
              unit="deg"
              min={0}
              max={355}
              step={5}
              decimals={0}
              onChange={(v) => onWindParamsChange({ ...windParams, prevailingDirDeg: v })}
            />
            <SliderField
              label="Tier 3 Dir. Meander σ_φ"
              value={windParams.dirMeanderStdDeg}
              unit="deg"
              min={0}
              max={75}
              step={2}
              decimals={0}
              onChange={(v) => onWindParamsChange({ ...windParams, dirMeanderStdDeg: v })}
            />
            <SliderField
              label="Deck Elevation z_deck"
              value={windParams.deckHeightM}
              unit="m"
              min={3}
              max={60}
              step={1}
              decimals={0}
              onChange={(v) => onWindParamsChange({ ...windParams, deckHeightM: v })}
            />
            <SliderField
              label="Surface Roughness z₀"
              value={windParams.roughnessZ0}
              unit="m"
              min={0.01}
              max={1.0}
              step={0.01}
              decimals={2}
              onChange={(v) => onWindParamsChange({ ...windParams, roughnessZ0: v })}
            />
            <SliderField
              label="Tier 1 Upper Wind Cap"
              value={windParams.maxEnvelopeWind}
              unit="m/s"
              min={4}
              max={25}
              step={1}
              decimals={0}
              onChange={(v) => onWindParamsChange({ ...windParams, maxEnvelopeWind: v })}
            />
            <SliderField
              label="Ambient Temperature T∞"
              value={windParams.ambientTempC}
              unit="°C"
              min={-30}
              max={40}
              step={1}
              decimals={0}
              onChange={(v) => onWindParamsChange({ ...windParams, ambientTempC: v })}
            />
          </div>
        </section>

        <hr className="border-slate-200" />

        {/* Section 2: Fire Source & Fuel Pool */}
        <section className="space-y-3">
          <h2 className="text-xs font-semibold text-slate-900">2. Fuel Type & Fire Source</h2>

          <div className="space-y-1">
            <span className="block text-[11px] text-slate-500">Fire Placement</span>
            <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-200 bg-slate-100 p-0.5">
              {(
                [
                  { id: 'on-deck', label: 'On Bridge Deck' },
                  { id: 'under-deck', label: 'Under Bridge Deck' },
                ] as Array<{ id: FirePosition; label: string }>
              ).map((opt) => {
                const active = fireParams.firePosition === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleFirePositionChange(opt.id)}
                    className={`rounded-xs px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-baseline justify-between text-[11px]">
              <span className="text-slate-500">
                {fireParams.firePosition === 'on-deck' ? 'Traffic Lane / Lateral Position' : 'Lateral Fire Position Across Bridge'}
              </span>
              <span className="font-mono font-medium text-slate-900 tabular-nums">
                Y = {fireParams.fireOffsetYM >= 0 ? '+' : ''}
                {fireParams.fireOffsetYM.toFixed(1)} m
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {BRIDGE_LANE_OPTIONS.map((lane) => {
                const active = Math.abs(fireParams.fireOffsetYM - lane.offsetYM) < 0.15;
                return (
                  <button
                    key={lane.id}
                    type="button"
                    title={lane.label}
                    onClick={() =>
                      onFireParamsChange({ ...fireParams, fireOffsetYM: lane.offsetYM })
                    }
                    className={`rounded border px-1 py-1 text-[10px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    {lane.shortLabel}
                  </button>
                );
              })}
            </div>
            <input
              type="range"
              aria-label="Lateral fire offset across bridge width"
              min={-4.5}
              max={4.5}
              step={0.2}
              value={fireParams.fireOffsetYM}
              onChange={(e) =>
                onFireParamsChange({ ...fireParams, fireOffsetYM: parseFloat(e.target.value) })
              }
              className="h-1.5 w-full cursor-pointer rounded-sm bg-slate-200"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] text-slate-500" htmlFor="fire-preset-select">
              Scenario Preset
            </label>
            <select
              id="fire-preset-select"
              value={fireParams.presetId}
              onChange={(e) => handleFirePresetSelect(e.target.value)}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              {FIRE_PRESETS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] text-slate-500" htmlFor="fuel-type-select">
              Fuel Class (sets q″_pool, χ_r, T_flame)
            </label>
            <select
              id="fuel-type-select"
              value={fireParams.fuelTypeId}
              onChange={(e) => handleFuelTypeChange(e.target.value as FuelTypeId)}
              className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              {FUEL_SPECS.map((fuel) => (
                <option key={fuel.id} value={fuel.id}>
                  {fuel.name} ({fuel.heatFluxMWm2.toFixed(2)} MW/m²)
                </option>
              ))}
            </select>
            <div className="font-mono text-[11px] text-slate-500 tabular-nums">
              Derived D = {fireParams.diameterM.toFixed(2)} m · Area = {poolAreaM2.toFixed(1)} m² · χ_r ={' '}
              {activeFuel.radiativeFraction.toFixed(2)}
            </div>
          </div>

          <SliderField
            label="Peak Fire Size Q_max"
            value={fireParams.hrrMW}
            unit="MW"
            min={5}
            max={180}
            step={5}
            decimals={0}
            onChange={handleHrrChange}
          />

          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={fireParams.overrideDiameter}
              onChange={(e) => {
                const override = e.target.checked;
                onFireParamsChange({
                  ...fireParams,
                  overrideDiameter: override,
                  diameterM: override
                    ? fireParams.diameterM
                    : derivePoolDiameterM(fireParams.hrrMW, fireParams.fuelTypeId),
                });
              }}
              className="rounded border-slate-300"
            />
            Manual diameter override (confined spill)
          </label>

          {fireParams.overrideDiameter && (
            <SliderField
              label="Confined Fire Diameter D"
              value={fireParams.diameterM}
              unit="m"
              min={1.5}
              max={15}
              step={0.5}
              onChange={(v) => onFireParamsChange({ ...fireParams, diameterM: v })}
            />
          )}
          <SliderField
            label="Fire Duration"
            value={fireParams.durationMin}
            unit="min"
            min={15}
            max={120}
            step={5}
            decimals={0}
            onChange={(v) => onFireParamsChange({ ...fireParams, durationMin: v })}
          />
          <SliderField
            label="Decay Onset"
            value={fireParams.decayStartFrac * 100}
            unit="% t"
            min={55}
            max={100}
            step={5}
            decimals={0}
            onChange={(v) => onFireParamsChange({ ...fireParams, decayStartFrac: v / 100 })}
          />
          <SliderField
            label={
              fireParams.firePosition === 'on-deck'
                ? 'Overhead Truss Height'
                : 'Deck Soffit Clearance'
            }
            value={fireParams.deckClearanceM}
            unit="m"
            min={3}
            max={16}
            step={0.5}
            onChange={(v) => onFireParamsChange({ ...fireParams, deckClearanceM: v })}
          />
          {fireParams.firePosition === 'under-deck' ? (
            <label className="flex cursor-pointer items-start gap-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={fireParams.enableSoffitCeilingJet}
                onChange={(e) =>
                  onFireParamsChange({ ...fireParams, enableSoffitCeilingJet: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-300"
              />
              <span>
                <span className="font-medium text-slate-900">Deck Soffit Ceiling-Jet</span>
                <span className="block text-[11px] text-slate-500">
                  Adds Alpert radial hot-gas spreading near z_deck.
                </span>
              </span>
            </label>
          ) : (
            <p className="rounded border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] leading-snug text-slate-600">
              Open-air roadway fire at <span className="font-mono text-slate-800">z = 0</span> on deck under unobstructed crosswind{' '}
              <span className="font-mono text-slate-800">U_deck</span> (no under-deck ceiling-jet confinement).
            </p>
          )}
        </section>

        <hr className="border-slate-200" />

        {/* Section 3: Structural Probe & Ensemble */}
        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-xs font-semibold text-slate-900">3. Target Probe & Ensemble</h2>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
              r = {Math.hypot(probe.x, probe.y - fireParams.fireOffsetYM).toFixed(1)} m
            </span>
          </div>

          <SliderField
            label="Probe X (East–West)"
            value={probe.x}
            unit="m"
            min={-16}
            max={16}
            step={0.5}
            onChange={(v) => onProbeChange({ ...probe, x: v })}
          />
          <SliderField
            label="Probe Y (North–South)"
            value={probe.y}
            unit="m"
            min={-16}
            max={16}
            step={0.5}
            onChange={(v) => onProbeChange({ ...probe, y: v })}
          />
          <SliderField
            label="Probe Height Z"
            value={probe.z}
            unit="m"
            min={1}
            max={16}
            step={0.5}
            onChange={(v) => onProbeChange({ ...probe, z: v })}
          />
          <SliderField
            label="Monte Carlo Runs (T2/T3)"
            value={ensembleCount}
            unit="runs"
            min={10}
            max={60}
            step={5}
            decimals={0}
            onChange={onEnsembleCountChange}
          />
        </section>
      </div>

      {/* Anchored Playback & Reseed Footer */}
      <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 p-3">
        <button
          type="button"
          onClick={onTogglePlay}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap"
        >
          {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          {isPlaying ? 'Pause Plume' : 'Play Real-Time'}
        </button>
        <button
          type="button"
          onClick={onReseed}
          className="flex items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          New Seed
        </button>
      </div>
    </aside>
  );
};
