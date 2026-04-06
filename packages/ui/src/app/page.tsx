import { useEffect, useState } from 'react';
import type { ExecutionSnapshot, StateResponse } from '@/lib/execution-state';
import { formatDateTime, getReviewStatusLabel, getTotalTokens } from '@/lib/dashboard';

function SummaryCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[color:rgb(15_23_42/0.82)] p-5 shadow-[var(--shadow-card)] backdrop-blur">
      <p className="text-sm text-slate-400">{label}</p>
      <p className="mt-3 text-2xl font-semibold tracking-tight text-white">{value}</p>
      <p className="mt-2 text-sm text-slate-500">{hint}</p>
    </div>
  );
}

export default function DashboardPage() {
  const [state, setState] = useState<StateResponse | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadLatestState() {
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
            message: error instanceof Error ? error.message : 'Failed to load state',
          });
        }
      }
    }

    void loadLatestState();

    return () => {
      cancelled = true;
    };
  }, []);

  const snapshot = state?.status === 'ok' ? state.data : undefined;
  const totalTokens = getTotalTokens(snapshot?.tokenUsage.total).toLocaleString();
  const completedTasks = String(
    snapshot?.tasks?.filter((task) => task.status === 'completed').length ?? 0,
  );

  return (
    <section className="space-y-8">
      <div className="space-y-3">
        <p className="text-sm font-medium uppercase tracking-[0.24em] text-blue-300">Overview</p>
        <h1 className="text-4xl font-semibold tracking-tight text-white">
          Welcome to BlueCode Dashboard
        </h1>
        <p className="max-w-2xl text-base leading-7 text-slate-400">
          Inspect the latest workflow execution, review status, and token usage from the local
          BlueCode state files.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          label="Workflow"
          value={snapshot?.workflow?.name ?? 'No workflow'}
          hint={snapshot?.workflow?.version ? `Version ${snapshot.workflow.version}` : 'Waiting for latest.json'}
        />
        <SummaryCard
          label="Recent Run"
          value={getReviewStatusLabel(snapshot)}
          hint={formatDateTime(snapshot?.timestamp)}
        />
        <SummaryCard
          label="Completed Tasks"
          value={completedTasks}
          hint={snapshot?.workflow?.trigger ? `Trigger: ${snapshot.workflow.trigger}` : 'No trigger metadata'}
        />
        <SummaryCard
          label="Total Tokens"
          value={totalTokens}
          hint={snapshot?.id ? `Run ID: ${snapshot.id}` : 'No execution ID'}
        />
      </div>

      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[color:rgb(15_23_42/0.72)] p-6 shadow-[var(--shadow-card)] backdrop-blur">
        <div className="flex flex-col gap-3 border-b border-white/10 pb-4">
          <h2 className="text-xl font-semibold text-white">Latest execution summary</h2>
          <p className="text-sm text-slate-400">
            {state === null && 'Loading latest.json from /api/state...'}
            {state?.status === 'no_data' && 'No latest.json file found. Run BlueCode once to populate state.'}
            {state?.status === 'error' && (state.message ?? 'Unable to read the latest state file.')}
            {state?.status === 'ok' &&
              (snapshot?.reviewResult?.summary ?? 'Latest snapshot loaded successfully.')}
          </p>
        </div>

        <dl className="mt-5 grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-white/10 bg-white/5 p-4">
            <dt className="text-sm text-slate-400">Review approval</dt>
            <dd className="mt-2 text-lg font-medium text-white">
              {snapshot?.reviewResult?.approved === undefined
                ? 'Unknown'
                : snapshot.reviewResult.approved
                  ? 'Approved'
                  : 'Rejected'}
            </dd>
          </div>
          <div className="rounded-xl border border-white/10 bg-white/5 p-4">
            <dt className="text-sm text-slate-400">Feedback count</dt>
            <dd className="mt-2 text-lg font-medium text-white">
              {snapshot?.reviewResult?.feedbacks?.length ?? 0}
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
