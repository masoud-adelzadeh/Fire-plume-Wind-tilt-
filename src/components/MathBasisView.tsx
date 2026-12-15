import React from 'react';
import { STEEL_ARCHETYPES } from '../engine/presets';
import { STANDARD_HC_FIRE } from '../engine/plumeAstModel';
import type { FireParams, FullSimulationOutput, ProbeLocation, WindParams } from '../engine/types';

interface MathBasisViewProps {
  simulation: FullSimulationOutput;
  windParams: WindParams;
  fireParams: FireParams;
  probe: ProbeLocation;
}

export const MathBasisView: React.FC<MathBasisViewProps> = ({
  simulation,
  windParams,
  fireParams,
  probe,
}) => {
  const samplePlumeMid =
    simulation.tier3.samplePlume[Math.floor(simulation.tier3.samplePlume.length / 2)];
  const residualSci = samplePlumeMid
    ? samplePlumeMid.astAnalyticalResidualC.toExponential(2)
    : '0.00e+0';

  return (
    <div className="mx-auto max-w-[1200px] space-y-8 p-6">
      <div className="border-b border-slate-200 pb-4">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          Solution Hierarchy: Closed-Form, Semi-Closed-Form & Numerical Solvers
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Each physics sub-problem uses the highest analytical tractability possible without sacrificing physical fidelity, with live evaluated diagnostics for your current scenario.
        </p>
      </div>

      {/* Tier 1: Exact Closed-Form */}
      <section className="space-y-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            01. Exact Closed-Form Solutions
          </h2>
          <span className="font-mono text-xs text-emerald-700">Zero iteration · Machine precision</span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-md border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Wickström AST via Ferrari Depressed Quartic
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Setting net surface heat flux to zero produces a depressed quartic with a guaranteed unique positive real root, solved directly via a cancellation-free Cardano cubic resolvent.
            </p>
            <div className="mt-3 rounded bg-slate-50 p-3 font-mono text-xs text-slate-800">
              <div>T_AST⁴ + p·T_AST − q = 0</div>
              <div className="mt-1 text-slate-500">
                p = h_c / (ε·σ),  q = (ε·q″_inc + h_c·T_g) / (ε·σ)
              </div>
              <div className="mt-1 text-slate-500">
                y³ + q·y − p²/8 = 0  ⇒  T_AST = ½(−√(2y) + √(2p/√(2y) − 2y))
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-slate-600 tabular-nums">
              <span>Live residual: {residualSci} K</span>
              <span>·</span>
              <span>T1–T3 h_c = {STANDARD_HC_FIRE} W/(m²·K)</span>
              <span>·</span>
              <span>T4 mean h_c = {simulation.tier4.meanHcWm2K.toFixed(1)} W/(m²·K)</span>
            </div>
          </div>

          <div className="rounded-md border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Wind Profile, Heskestad Plume & Thomas Tilt
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Boundary-layer height scaling, mean flame length, dimensionless wind speed u*, and flame tilt angle θ are evaluated analytically at every step.
            </p>
            <div className="mt-3 rounded bg-slate-50 p-3 font-mono text-xs text-slate-800">
              <div>U(z_deck) = U₁₀ · ln(z_deck / z₀) / ln(10 / z₀)</div>
              <div className="mt-1">L_f = 0.235·Q^(2/5) − 1.02·D</div>
              <div className="mt-1">cos(θ) = min(1, (u*)^(−1/2))</div>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-slate-600 tabular-nums">
              <span>U_deck = {simulation.deckMeanWindMs.toFixed(2)} m/s</span>
              <span>·</span>
              <span>L_f = {(samplePlumeMid?.flameHeightM ?? 0).toFixed(2)} m</span>
              <span>·</span>
              <span>Q_max = {fireParams.hrrMW} MW</span>
            </div>
          </div>
        </div>
      </section>

      {/* Tier 2: Semi-Closed-Form */}
      <section className="space-y-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            02. Semi-Closed-Form Solutions
          </h2>
          <span className="font-mono text-xs text-blue-700">Analytical core + 1D refinement or linearization</span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-md border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Tier 1 Spatial Worst-Case Wind Envelope
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Optimal wind direction is exact closed-form (azimuth pointing from fire to target). Optimal wind speed U* uses the analytical flame-alignment speed u*_align = sec²(atan(r/z)) as an initial bracket, refined via 12-step 1D Golden-Section search to capture the exact trade-off between flame proximity and crosswind dilution.
            </p>
            <div className="mt-3 rounded bg-slate-50 p-3 font-mono text-xs text-slate-800">
              <div>φ* = atan2(y, x)  [Exact Closed-Form]</div>
              <div className="mt-1">U* = argmax_[0, U_max] T_AST(r, z; U, φ*)</div>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-slate-600 tabular-nums">
              <span>Probe r = {Math.hypot(probe.x, probe.y).toFixed(1)} m</span>
              <span>·</span>
              <span>φ* = {simulation.tier1.optimalDirDeg.toFixed(1)}°</span>
              <span>·</span>
              <span>U* = {simulation.tier1.optimalWindMs.toFixed(2)} m/s</span>
              <span>·</span>
              <span>Peak AST = {simulation.tier1.peakAstC.toFixed(0)} °C</span>
            </div>
          </div>

          <div className="rounded-md border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Linearized Exponential Steel Thermal Response
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Because radiation (T⁴) and Eurocode 3 c_s(T) are nonlinear, an exact closed-form T_s(t) does not exist. Linearizing radiative transfer at the midpoint temperature T_mid = ½(T∞ + T_AST) yields a fast semi-closed-form estimate whose live accuracy against RK4 is tracked below.
            </p>
            <div className="mt-3 rounded bg-slate-50 p-3 font-mono text-xs text-slate-800">
              <div>T_s(t) ≈ T∞ + (T_AST − T∞)·(1 − exp(−t_eff / τ_s))</div>
              <div className="mt-1 text-slate-500">
                τ_s = (ρ_s · c_eff) / (h_eff · Am/V),  h_eff = h_c + 4·ε·σ·T_mid³
              </div>
            </div>
            <div className="mt-3 space-y-1 font-mono text-xs text-slate-600 tabular-nums">
              {simulation.reductionFits.map((fit) => {
                const arch = STEEL_ARCHETYPES.find((a) => a.id === fit.archetypeId);
                return (
                  <div key={fit.archetypeId} className="flex justify-between">
                    <span>{arch?.shortName} (Am/V={arch?.sectionFactor})</span>
                    <span>
                      τ_s = {fit.tauThermalMin.toFixed(1)} min · RMSE ±{fit.semiClosedRmseC.toFixed(1)} °C
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Tier 3 & 4: Numerical Fit & Full Numerical Solver */}
      <section className="space-y-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            03. Numerical Transfer Factors & Full Time-Domain Solver
          </h2>
          <span className="font-mono text-xs text-amber-700">Stochastic Kaimal/O–U + Eurocode 3 RK4</span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-md border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Empirical Conservatism Reduction Factors (Numerical Fit)
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              For stochastic Tiers 2 & 3, the simulator extracts dimensionless reduction ratios γ_k = ΔT_s(Tier k) / ΔT_s(Tier 1) directly from the active {simulation.ensembleCount}-run ensemble, quantifying how much conservatism Tier 1 adds for each section size.
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left font-mono text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5 font-sans font-medium">Archetype</th>
                    <th className="py-1.5 text-right font-medium">γ₂ (T2/T1)</th>
                    <th className="py-1.5 text-right font-medium">γ₃ (T3/T1)</th>
                    <th className="py-1.5 text-right font-medium">γ₄ (T4/T1)</th>
                    <th className="py-1.5 text-right font-medium">Cool Δ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {simulation.reductionFits.map((fit) => {
                    const arch = STEEL_ARCHETYPES.find((a) => a.id === fit.archetypeId);
                    return (
                      <tr key={fit.archetypeId}>
                        <td className="py-1.5 font-sans text-slate-900">{arch?.shortName}</td>
                        <td className="py-1.5 text-right text-amber-700">{fit.tier2P95Ratio.toFixed(3)}</td>
                        <td className="py-1.5 text-right text-cyan-700">{fit.tier3P95Ratio.toFixed(3)}</td>
                        <td className="py-1.5 text-right text-emerald-700">{fit.tier4P95Ratio.toFixed(3)}</td>
                        <td className="py-1.5 text-right text-emerald-700">
                          {fit.tier4CoolingDeltaC >= 0 ? '−' : '+'}
                          {Math.abs(fit.tier4CoolingDeltaC).toFixed(0)}°C
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-md border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Full Numerical Synthesis & RK4 ODE Integration
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Where closed-form expressions cannot capture turbulent gust superposition, random wind meander, or the 735 °C steel phase-change specific-heat spike, the engine executes a fast deterministic numerical pipeline in-browser.
            </p>
            <ul className="mt-3 space-y-2 text-xs text-slate-700">
              <li>
                <strong className="text-slate-900">Kaimal Spectral Turbulence:</strong> 24 log-spaced harmonic modes (0.0008–0.20 Hz) normalized to variance (I_u · U_deck)² with random phase angles.
              </li>
              <li>
                <strong className="text-slate-900">Ornstein–Uhlenbeck Meander (Tier 3):</strong> Continuous-time mean-reverting directional random walk with σ_φ = {windParams.dirMeanderStdDeg}° and correlation scale τ_m = {windParams.meanderTimeScaleSec} s.
              </li>
              <li>
                <strong className="text-slate-900">Tier 4 Forced Wind Cooling h_c(U):</strong> Dynamic crossflow correlation h_c(U) = max(9 + 16·f_plume, 11.4·U^0.8 / L^0.2) coupled into both Ferrari AST and RK4 steel ODE, reusing Tier 3 wind seeds for zero-noise comparison.
              </li>
              <li>
                <strong className="text-slate-900">Eurocode 3 RK4 Thermal Integrator:</strong> Sub-stepped 4th-order Runge–Kutta integration using full EN 1993-1-2 c_s(T_s) across every Monte Carlo realization.
              </li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
};
