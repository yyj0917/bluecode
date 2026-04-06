'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { HistoryResponse, HistorySummary } from '@/lib/execution-state';
import { formatCurrency, formatShortDateTime } from '@/lib/dashboard';

function ResultBadge({ item }: { item: HistorySummary }) {
  const rejected = item.reviewApproved === false || item.status === 'failed';

  return (
    <span
      className={[
        'inline-flex rounded-full px-2.5 py-1 text-xs font-semibold uppercase tracking-[0.14em]',
        rejected ? 'bg-red-500/15 text-red-200' : 'bg-green-500/15 text-green-200',
      ].join(' ')}
    >
      {rejected ? 'Rejected' : 'Approved'}
    </span>
  );
}

export default function HistoryPage() {
  const [state, setState] = useState<HistoryResponse | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadHistory() {
      try {
        const response = await fetch('/api/history', { cache: 'no-store' });
        const payload = (await response.json()) as HistoryResponse;

        if (!cancelled) {
          setState(payload);
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Failed to load history',
          });
        }
      }
    }

    void loadHistory();

    return () => {
      cancelled = true;
    };
  }, []);

  const items = state?.status === 'ok' ? state.items : [];

  return (
    <section className="space-y-8">
      <div className="space-y-3">
        <p className="text-sm font-medium uppercase tracking-[0.24em] text-blue-300">History</p>
        <h1 className="text-4xl font-semibold tracking-tight text-white">Execution History</h1>
        <p className="max-w-2xl text-base leading-7 text-slate-400">
          Review previous BlueCode runs with token and cost summaries.
        </p>
      </div>

      <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[color:rgb(15_23_42/0.72)] shadow-[var(--shadow-card)] backdrop-blur">
        <table className="min-w-full divide-y divide-white/10 text-left text-sm">
          <thead className="bg-white/5 text-slate-400">
            <tr>
              <th className="px-5 py-4 font-medium">Date</th>
              <th className="px-5 py-4 font-medium">Branch</th>
              <th className="px-5 py-4 font-medium">Result</th>
              <th className="px-5 py-4 font-medium">Tokens</th>
              <th className="px-5 py-4 font-medium">Cost</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {items.map((item) => (
              <tr key={item.id} className="transition hover:bg-white/5">
                <td className="px-5 py-4">
                  <Link href={`/history/${item.id}`} className="block text-slate-200">
                    {formatShortDateTime(item.timestamp)}
                  </Link>
                </td>
                <td className="px-5 py-4 text-slate-300">{item.branch}</td>
                <td className="px-5 py-4">
                  <ResultBadge item={item} />
                </td>
                <td className="px-5 py-4 text-slate-300">
                  {item.totalTokens.toLocaleString('en-US')}
                </td>
                <td className="px-5 py-4 text-slate-300">{formatCurrency(item.totalCost)}</td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={5} className="px-5 py-8 text-center text-slate-400">
                  {state === null && 'Loading history...'}
                  {state?.status === 'error' && (state.message ?? 'Failed to load history.')}
                  {state?.status === 'ok' && 'No history entries available yet.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
