import { formatCurrency } from '@/lib/dashboard';

interface CostSummaryRow {
  agentId: string;
  cost: number;
  inputTokens: number;
  outputTokens: number;
}

interface CostSummaryProps {
  totalCost: number;
  maxCostPerPush?: number;
  rows: CostSummaryRow[];
}

export function CostSummary({ totalCost, maxCostPerPush, rows }: CostSummaryProps) {
  const usagePercent = maxCostPerPush ? Math.min((totalCost / maxCostPerPush) * 100, 100) : 0;

  return (
    <section className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[color:rgb(15_23_42/0.72)] p-6 shadow-[var(--shadow-card)] backdrop-blur">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium uppercase tracking-[0.18em] text-blue-300">
            Cost Summary
          </p>
          <div className="flex items-end justify-between gap-3">
            <div>
              <h2 className="text-3xl font-semibold tracking-tight text-white">
                {formatCurrency(totalCost)}
              </h2>
              <p className="mt-2 text-sm text-slate-400">Estimated spend for the selected run.</p>
            </div>
            <div className="text-right text-sm text-slate-400">
              <p>Budget</p>
              <p className="mt-1 font-medium text-slate-200">
                {maxCostPerPush ? formatCurrency(maxCostPerPush) : 'Not configured'}
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-sm text-slate-400">
            <span>Budget usage</span>
            <span>{maxCostPerPush ? `${usagePercent.toFixed(1)}%` : 'N/A'}</span>
          </div>
          <div className="h-3 overflow-hidden rounded-full bg-white/10">
            <div
              className={[
                'h-full rounded-full transition-all',
                maxCostPerPush && totalCost > maxCostPerPush ? 'bg-red-500' : 'bg-blue-500',
              ].join(' ')}
              style={{ width: `${maxCostPerPush ? usagePercent : 0}%` }}
            />
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border border-white/10">
          <table className="min-w-full divide-y divide-white/10 text-left text-sm">
            <thead className="bg-white/5 text-slate-400">
              <tr>
                <th className="px-4 py-3 font-medium">Agent</th>
                <th className="px-4 py-3 font-medium">Input</th>
                <th className="px-4 py-3 font-medium">Output</th>
                <th className="px-4 py-3 font-medium">Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {rows.map((row) => (
                <tr key={row.agentId} className="bg-black/10 text-slate-200">
                  <td className="px-4 py-3 font-medium text-white">{row.agentId}</td>
                  <td className="px-4 py-3">{row.inputTokens.toLocaleString('en-US')}</td>
                  <td className="px-4 py-3">{row.outputTokens.toLocaleString('en-US')}</td>
                  <td className="px-4 py-3">{formatCurrency(row.cost)}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-center text-slate-400">
                    No token usage available.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
