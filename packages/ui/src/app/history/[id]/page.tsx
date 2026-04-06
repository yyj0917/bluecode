'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ReviewResultCard } from '@/components/dashboard/ReviewResultCard';
import type { ExecutionSnapshot, StateResponse } from '@/lib/execution-state';
import {
  formatCurrency,
  formatDateTime,
  formatRelativeDuration,
  getReviewStatusLabel,
  getSnapshotTotalCost,
  getTotalTokens,
} from '@/lib/dashboard';

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
      <p className="text-sm text-slate-400">{label}</p>
      <p className="mt-2 text-lg font-semibold text-white">{value}</p>
    </div>
  );
}

export default function HistoryDetailPage() {
  const params = useParams<{ id: string }>();
  const [snapshot, setSnapshot] = useState<ExecutionSnapshot | undefined>(undefined);
  const [state, setState] = useState<StateResponse | { status: 'error'; message?: string } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const id = params.id;

      if (!id) {
        return;
      }

      try {
        const response = await fetch(`/api/history/${id}`, { cache: 'no-store' });
        const payload = (await response.json()) as StateResponse;

        if (!cancelled) {
          setState(payload);
          if (payload.status === 'ok') {
            setSnapshot(payload.data);
          }
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Failed to load history entry',
          });
        }
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [params.id]);

  return (
    <section className="space-y-8">
      <div className="space-y-4">
        <Link href="/history" className="inline-flex text-sm font-medium text-blue-300">
          ← Back to history
        </Link>
        <div className="space-y-2">
          <p className="text-sm font-medium uppercase tracking-[0.24em] text-blue-300">
            Execution Detail
          </p>
          <h1 className="text-4xl font-semibold tracking-tight text-white">
            {formatDateTime(snapshot?.completedAt ?? snapshot?.startedAt ?? snapshot?.timestamp)}
          </h1>
          <p className="text-base text-slate-400">
            {state === null && 'Loading execution detail...'}
            {state?.status === 'error' && (state.message ?? 'Failed to load execution detail.')}
            {state?.status === 'ok' &&
              `Run ${snapshot?.id ?? ''} on ${snapshot?.git?.branch ?? 'unknown branch'}`}
          </p>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Result" value={getReviewStatusLabel(snapshot)} />
        <StatCard label="Branch" value={snapshot?.git?.branch ?? '-'} />
        <StatCard
          label="Duration"
          value={formatRelativeDuration(snapshot?.startedAt, snapshot?.completedAt) ?? '-'}
        />
        <StatCard label="Files Changed" value={String(snapshot?.git?.filesChanged ?? 0)} />
        <StatCard
          label="Tokens"
          value={getTotalTokens(snapshot?.tokenUsage.total).toLocaleString('en-US')}
        />
        <StatCard label="Cost" value={formatCurrency(getSnapshotTotalCost(snapshot))} />
      </div>

      {snapshot && <ReviewResultCard result={snapshot.reviewResult} />}
    </section>
  );
}
