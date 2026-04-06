'use client';

import { Handle, Position, type NodeProps } from 'reactflow';
import type { AgentStatus } from '@/lib/execution-state';

export interface AgentNodeData {
  agentId: string;
  label: string;
  status: AgentStatus;
  inputTokens: number;
  outputTokens: number;
  modelName: string;
}

const statusStyles: Record<AgentStatus, { badge: string; dot: string; label: string }> = {
  pending: {
    badge: 'border-slate-600 bg-slate-800/80 text-slate-300',
    dot: 'bg-slate-400',
    label: 'Pending',
  },
  running: {
    badge: 'border-blue-500/50 bg-blue-500/15 text-blue-200',
    dot: 'bg-blue-400',
    label: 'Running',
  },
  completed: {
    badge: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
    dot: 'bg-emerald-400',
    label: 'Completed',
  },
  failed: {
    badge: 'border-red-500/40 bg-red-500/15 text-red-200',
    dot: 'bg-red-400',
    label: 'Failed',
  },
  killed: {
    badge: 'border-red-500/40 bg-red-500/15 text-red-200',
    dot: 'bg-red-400',
    label: 'Killed',
  },
  skipped: {
    badge: 'border-slate-600 bg-slate-800/80 text-slate-300',
    dot: 'bg-slate-400',
    label: 'Skipped',
  },
};

export function AgentNode({ data, selected }: NodeProps<AgentNodeData>) {
  const style = statusStyles[data.status];

  return (
    <div
      className={[
        'w-[240px] rounded-[var(--radius-card)] border bg-slate-950/95 p-4 shadow-[var(--shadow-card)] backdrop-blur',
        selected ? 'border-blue-400 ring-2 ring-blue-500/30' : 'border-white/10',
      ].join(' ')}
    >
      <Handle type="target" position={Position.Left} className="!h-3 !w-3 !border-0 !bg-slate-500" />

      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Agent</p>
          <h3 className="mt-1 text-base font-semibold tracking-tight text-white">{data.label}</h3>
          <p className="mt-1 text-xs text-slate-400">{data.agentId}</p>
        </div>
        <span className="text-xl">🤖</span>
      </div>

      <div className="mt-4 flex items-center gap-2">
        <span className={`h-2.5 w-2.5 rounded-full ${style.dot}`} />
        <span className={`rounded-full border px-2.5 py-1 text-xs font-medium ${style.badge}`}>
          {style.label}
        </span>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div className="rounded-lg border border-white/8 bg-white/5 p-3">
          <dt className="text-xs uppercase tracking-wide text-slate-500">Tokens</dt>
          <dd className="mt-1 text-sm font-medium text-white">
            {(data.inputTokens + data.outputTokens).toLocaleString()}
          </dd>
          <dd className="mt-1 text-xs text-slate-400">
            {data.inputTokens.toLocaleString()} in / {data.outputTokens.toLocaleString()} out
          </dd>
        </div>
        <div className="rounded-lg border border-white/8 bg-white/5 p-3">
          <dt className="text-xs uppercase tracking-wide text-slate-500">Model</dt>
          <dd className="mt-1 text-sm font-medium text-white">{data.modelName}</dd>
        </div>
      </dl>

      <Handle type="source" position={Position.Right} className="!h-3 !w-3 !border-0 !bg-blue-400" />
    </div>
  );
}
