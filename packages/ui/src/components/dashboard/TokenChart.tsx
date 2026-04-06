'use client';

import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

interface TokenChartDatum {
  agentId: string;
  inputTokens: number;
  outputTokens: number;
}

interface TokenChartProps {
  data: TokenChartDatum[];
  height?: number;
}

export function TokenChart({ data, height = 320 }: TokenChartProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <section className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[color:rgb(15_23_42/0.72)] p-6 shadow-[var(--shadow-card)] backdrop-blur">
      <div className="mb-6 flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.18em] text-blue-300">
            Agent Tokens
          </p>
          <h2 className="mt-2 text-xl font-semibold text-white">Input / Output token usage</h2>
        </div>
      </div>

      <div style={{ height }}>
        {mounted ? (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} barCategoryGap={18}>
              <CartesianGrid stroke="rgba(148, 163, 184, 0.16)" vertical={false} />
              <XAxis
                dataKey="agentId"
                tick={{ fill: '#cbd5e1', fontSize: 12 }}
                axisLine={{ stroke: 'rgba(148, 163, 184, 0.22)' }}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: '#94a3b8', fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(value: number) => value.toLocaleString('en-US')}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  border: '1px solid rgba(148, 163, 184, 0.2)',
                  borderRadius: '12px',
                  color: '#e2e8f0',
                }}
                formatter={(value) =>
                  typeof value === 'number' ? value.toLocaleString('en-US') : String(value ?? '')
                }
              />
              <Legend />
              <Bar
                dataKey="inputTokens"
                name="Input"
                stackId="tokens"
                fill="#3b82f6"
                radius={[6, 6, 0, 0]}
              />
              <Bar
                dataKey="outputTokens"
                name="Output"
                stackId="tokens"
                fill="#10b981"
                radius={[6, 6, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex h-full items-center justify-center rounded-2xl border border-dashed border-white/10 text-sm text-slate-400">
            Loading chart...
          </div>
        )}
      </div>
    </section>
  );
}
