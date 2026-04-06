import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { executionSnapshotSchema, type ExecutionSnapshot } from './types.js';
import type { WorkflowSnapshot } from '../swarm/coordinator.js';
import type { ReviewResult } from '../agents/types.js';
import { reviewResultSchema } from '../agents/types.js';
import type { TokenUsage } from '../models/types.js';

function getStateDir(bluecodeDir: string): string {
  return join(bluecodeDir, '.state');
}

function getLatestPath(bluecodeDir: string): string {
  return join(getStateDir(bluecodeDir), 'latest.json');
}

function getHistoryDir(bluecodeDir: string): string {
  return join(getStateDir(bluecodeDir), 'history');
}

function formatHistoryFilename(timestamp: number): string {
  return `${new Date(timestamp).toISOString().replaceAll(':', '-')}.json`;
}

function parseSnapshotFile(filePath: string): ExecutionSnapshot | null {
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown;
    const parsed = executionSnapshotSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Coordinator의 WorkflowSnapshot을 UI용 ExecutionSnapshot으로 변환.
 */
export function transformWorkflowToSnapshot(workflowSnapshot: WorkflowSnapshot): ExecutionSnapshot {
  const { run, tasks, timestamp } = workflowSnapshot;

  const taskSnapshots = Object.values(tasks).map((t) => ({
    id: t.id,
    agentId: t.agentId,
    status: t.status as any,
    startedAt: t.startedAt,
    completedAt: t.completedAt,
    output: t.output,
    error: t.error,
  }));

  // review-result 노드의 출력을 ReviewResult로 파싱 시도
  const rawReview = run.results['review-result'];
  const reviewResult = reviewResultSchema.safeParse(rawReview).success
    ? (rawReview as ReviewResult)
    : undefined;

  // 에이전트별 토큰 사용량 집계
  const byAgent: Record<string, TokenUsage> = {};
  const totalUsage: TokenUsage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  };

  for (const t of Object.values(tasks)) {
    if (t.tokenUsage) {
      const current = byAgent[t.agentId] || {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      };
      
      const inp = t.tokenUsage.input_tokens || 0;
      const out = t.tokenUsage.output_tokens || 0;
      
      current.input_tokens += inp;
      current.output_tokens += out;
      byAgent[t.agentId] = current;

      totalUsage.input_tokens += inp;
      totalUsage.output_tokens += out;
    }
  }

  return {
    id: run.id,
    workflow: run.config,
    tasks: taskSnapshots,
    nodeTaskMap: run.taskIds,
    tokenUsage: {
      byAgent,
      total: totalUsage,
    },
    reviewResult,
    timestamp,
  };
}

export function saveSnapshot(snapshot: ExecutionSnapshot, bluecodeDir: string): void {
  const parsed = executionSnapshotSchema.parse(snapshot);
  const stateDir = getStateDir(bluecodeDir);
  const historyDir = getHistoryDir(bluecodeDir);
  const latestPath = getLatestPath(bluecodeDir);

  mkdirSync(stateDir, { recursive: true });
  mkdirSync(historyDir, { recursive: true });

  writeFileSync(latestPath, JSON.stringify(parsed, null, 2), 'utf-8');

  const historyPath = join(historyDir, formatHistoryFilename(parsed.timestamp));
  try {
    copyFileSync(latestPath, historyPath);
  } catch (error) {
    console.warn(
      `[state] failed to copy snapshot history: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export function loadLatestSnapshot(bluecodeDir: string): ExecutionSnapshot | null {
  const latestPath = getLatestPath(bluecodeDir);

  if (!existsSync(latestPath)) {
    return null;
  }

  return parseSnapshotFile(latestPath);
}

export function loadHistory(bluecodeDir: string, limit?: number): ExecutionSnapshot[] {
  const historyDir = getHistoryDir(bluecodeDir);

  if (!existsSync(historyDir)) {
    return [];
  }

  const snapshots = readdirSync(historyDir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => parseSnapshotFile(join(historyDir, file)))
    .filter((snapshot): snapshot is ExecutionSnapshot => snapshot !== null)
    .sort((a, b) => b.timestamp - a.timestamp);

  return limit === undefined ? snapshots : snapshots.slice(0, limit);
}
