'use client';

import { useEffect, useState } from 'react';
import { CostSummary } from '@/components/dashboard/CostSummary';
import { TokenChart } from '@/components/dashboard/TokenChart';
import type { ExecutionSnapshot, StateResponse } from '@/lib/execution-state';
import { estimateCostUSD, formatCurrency, getSnapshotTotalCost, getTotalTokens } from '@/lib/dashboard';

interface HistoryBudgetResponse {
  status: 'ok' | 'error';
  budget?: {
    maxCostPerPush?: number;
  };
}

function SummaryTile({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[color:rgb(15_23_42/0.72)] p-5 shadow-[var(--shadow-card)] backdrop-blur">
      <p className="text-sm text-slate-400">{label}</p>
      <p className="mt-3 text-2xl font-semibold tracking-tight text-white">{value}</p>
      <p className="mt-2 text-sm text-slate-500">{hint}</p>
    </div>
  );
}

export default function TokensPage() {
  const [state, setState] = useState<StateResponse | null>(null);
  const [maxCostPerPush, setMaxCostPerPush] = useState<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const [stateResponse, historyResponse] = await Promise.all([
          fetch('/api/state', { cache: 'no-store' }),
          fetch('/api/history?limit=1', { cache: 'no-store' }),
        ]);

        const [statePayload, historyPayload] = (await Promise.all([
          stateResponse.json(),
          historyResponse.json(),
        ])) as [StateResponse, HistoryBudgetResponse];

        if (!cancelled) {
          setState(statePayload);
          setMaxCostPerPush(historyPayload.status === 'ok' ? historyPayload.budget?.maxCostPerPush : undefined);
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Failed to load token dashboard',
          });
        }
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, []);

  const snapshot: ExecutionSnapshot | undefined = state?.status === 'ok' ? state.data : undefined;
  const byAgent = snapshot?.tokenUsage.byAgent ?? {};
  const rows = Object.entries(byAgent).map(([agentId, usage]) => ({
    agentId,
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cost: estimateCostUSD(agentId, usage),
  }));
  const totalTokens = getTotalTokens(snapshot?.tokenUsage.total);
  const totalCost = getSnapshotTotalCost(snapshot);
  const averageCost = rows.length > 0 ? totalCost / rows.length : 0;
  const averageTokens = rows.length > 0 ? totalTokens / rows.length : 0;

  return (
    <section className="space-y-8">
      <div className="space-y-3">
        <p className="text-sm font-medium uppercase tracking-[0.24em] text-blue-300">
          Token Usage
        </p>
        <h1 className="text-4xl font-semibold tracking-tight text-white">Token Dashboard</h1>
        <p className="max-w-2xl text-base leading-7 text-slate-400">
          Track per-agent input and output tokens from the latest BlueCode execution.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <SummaryTile
          label="Total Tokens"
          value={totalTokens.toLocaleString('en-US')}
          hint="Combined input, output, and cache tokens"
        />
        <SummaryTile
          label="Active Agents"
          value={String(rows.length)}
          hint="Agents that reported token usage"
        />
        <SummaryTile
          label="Total Cost"
          value={formatCurrency(totalCost)}
          hint="Estimated spend from current token totals"
        />
        <SummaryTile
          label="Average Cost"
          value={formatCurrency(averageCost)}
          hint={`Average ${Math.round(averageTokens).toLocaleString('en-US')} tokens per agent`}
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <TokenChart data={rows} />
        <CostSummary totalCost={totalCost} maxCostPerPush={maxCostPerPush} rows={rows} />
      </div>

      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[color:rgb(15_23_42/0.72)] p-5 text-sm text-slate-400 shadow-[var(--shadow-card)] backdrop-blur">
        {state === null && 'Loading latest token usage...'}
        {state?.status === 'no_data' && 'No latest state found. Run BlueCode once to populate token data.'}
        {state?.status === 'error' && (state.message ?? 'Failed to load token dashboard.')}
        {state?.status === 'ok' && rows.length === 0 && 'Latest execution contains no token usage records.'}
      </div>
    </section>
  );
}
