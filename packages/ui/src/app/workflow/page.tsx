'use client';

import { useEffect, useState } from 'react';
import { WorkflowCanvas } from '@/components/workflow/WorkflowCanvas';
import type { StateResponse } from '@/lib/execution-state';

export default function WorkflowPage() {
  const [state, setState] = useState<StateResponse | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadState() {
      try {
        const response = await fetch('/api/state', { cache: 'no-store' });
        const payload = (await response.json()) as StateResponse;

        if (!cancelled) {
          setState(payload);
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Failed to load workflow state',
          });
        }
      }
    }

    void loadState();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="space-y-6">
      <div className="space-y-3">
        <p className="text-sm font-medium uppercase tracking-[0.24em] text-blue-300">Workflow</p>
        <h1 className="text-4xl font-semibold tracking-tight text-white">Workflow Visualization</h1>
        <p className="max-w-3xl text-base leading-7 text-slate-400">
          Track execution state, token usage, and agent outputs for the latest BlueCode run.
        </p>
      </div>

      {state === null && (
        <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-slate-950/70 p-6 text-sm text-slate-400">
          Loading workflow state from <code>/api/state</code>...
        </div>
      )}

      {state?.status === 'error' && (
        <div className="rounded-[var(--radius-card)] border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-200">
          {state.message ?? 'Failed to load workflow state.'}
        </div>
      )}

      {state?.status === 'no_data' && (
        <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-slate-950/70 p-6 text-sm text-slate-300">
          Run <code>bluecode push</code> first to see workflow.
        </div>
      )}

      {state?.status === 'ok' && <WorkflowCanvas snapshot={state.data} />}
    </section>
  );
}
