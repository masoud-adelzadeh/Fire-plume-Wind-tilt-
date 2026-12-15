import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { ASSUMPTIONS_REGISTER } from '../engine/presets';
import type { AssumptionItem } from '../engine/types';

export const AssumptionsView: React.FC = () => {
  const [statusFilter, setStatusFilter] = useState<'all' | 'Active' | 'Deferred'>('all');

  const filtered = ASSUMPTIONS_REGISTER.filter((item) =>
    statusFilter === 'all' ? true : item.status === statusFilter
  );

  const handleDownloadMarkdown = () => {
    const lines = [
      '# PyroWind AST — Engineering Assumptions & Phase 2 Revisit Register',
      '',
      `Generated: ${new Date().toISOString().slice(0, 10)}`,
      '',
      ...ASSUMPTIONS_REGISTER.flatMap((a) => [
        `## ${a.title} [${a.status} · ${a.category} · Bias: ${a.bias}]`,
        `- **Model / Formula:** \`${a.formulaOrValue}\``,
        `- **Rationale:** ${a.rationale}`,
        `- **Revisit Plan:** ${a.revisitPlan}`,
        '',
      ]),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pyrowind-ast-assumptions-register.md';
    link.click();
    URL.revokeObjectURL(url);
  };

  const biasTextColor = (bias: AssumptionItem['bias']) => {
    if (bias === 'Conservative') return 'text-amber-700';
    if (bias === 'Non-Conservative') return 'text-red-700';
    if (bias === 'Context-Dependent') return 'text-blue-700';
    return 'text-slate-600';
  };

  return (
    <div className="mx-auto max-w-[1200px] space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            Documented Engineering Assumptions & Revisit Register
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Explicit audit trail of active Phase 2 physics (including Tier 4 forced wind cooling, dimensionless thermal master curves, and optional Alpert soffit ceiling-jet) alongside remaining Phase 3 deferrals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
            {(['all', 'Active', 'Deferred'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  statusFilter === status
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {status === 'all' ? `All (${ASSUMPTIONS_REGISTER.length})` : status}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleDownloadMarkdown}
            className="flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Export Markdown
          </button>
        </div>
      </div>

      {/* Assumptions List */}
      <div className="divide-y divide-slate-200 rounded-md border border-slate-200 bg-white">
        {filtered.map((item, idx) => (
          <article key={item.id} className="p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-2 text-xs text-slate-500">
                <span className="font-mono font-semibold text-slate-400">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <span>{item.category}</span>
                <span aria-hidden="true">·</span>
                <span className={item.status === 'Deferred' ? 'font-semibold text-blue-700' : 'text-slate-700'}>
                  {item.status === 'Deferred' ? 'Deferred for Phase 3' : 'Active'}
                </span>
                <span aria-hidden="true">·</span>
                <span className={`font-medium ${biasTextColor(item.bias)}`}>
                  Effect: {item.bias}
                </span>
              </div>
            </div>

            <h2 className="mt-1.5 text-sm font-semibold text-slate-900">{item.title}</h2>

            <div className="mt-2 rounded bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800">
              {item.formulaOrValue}
            </div>

            <div className="mt-3 grid grid-cols-1 gap-4 text-xs leading-relaxed md:grid-cols-2">
              <div>
                <div className="font-semibold text-slate-700">Engineering Rationale</div>
                <p className="mt-1 text-slate-600">{item.rationale}</p>
              </div>
              <div>
                <div className="font-semibold text-slate-700">How We Will Revisit This</div>
                <p className="mt-1 text-slate-600">{item.revisitPlan}</p>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
};
