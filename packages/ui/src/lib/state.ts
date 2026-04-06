import { access, readdir, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, join } from 'node:path';
import { estimateCostUSD, getTotalTokens } from '@/lib/dashboard';
import type { ExecutionSnapshot, HistorySummary } from '@/lib/execution-state';

export type LatestStateResponse =
  | { status: 'no_data' }
  | { status: 'ok'; data: Record<string, unknown> };

export function getBluecodeDir(): string {
  return process.env.BLUECODE_DIR ?? process.cwd();
}

function resolveBluecodeBaseDir(): string {
  const bluecodeDir = getBluecodeDir();
  return basename(bluecodeDir) === '.bluecode' ? bluecodeDir : join(bluecodeDir, '.bluecode');
}

export function getStateDir(): string {
  return join(resolveBluecodeBaseDir(), '.state');
}

export function getLatestStatePath(): string {
  return join(getStateDir(), 'latest.json');
}

export function getHistoryDir(): string {
  return join(getStateDir(), 'history');
}

export function getConfigPath(): string {
  return join(resolveBluecodeBaseDir(), 'config.json');
}

export async function readLatestState(): Promise<LatestStateResponse> {
  const latestPath = getLatestStatePath();

  try {
    await access(latestPath, constants.F_OK);
  } catch {
    return { status: 'no_data' };
  }

  const raw = await readFile(latestPath, 'utf-8');
  return { status: 'ok', data: JSON.parse(raw) as Record<string, unknown> };
}

function parseSnapshot(raw: string): ExecutionSnapshot {
  return JSON.parse(raw) as ExecutionSnapshot;
}

function getSnapshotTimestamp(snapshot: ExecutionSnapshot, fallback: number): number {
  return snapshot.completedAt ?? snapshot.startedAt ?? snapshot.timestamp ?? fallback;
}

function toHistorySummary(
  filename: string,
  modifiedAt: number,
  snapshot: ExecutionSnapshot,
): HistorySummary {
  return {
    id: snapshot.id || filename.replace(/\.json$/u, ''),
    filename,
    modifiedAt,
    status: snapshot.status,
    reviewApproved: snapshot.reviewResult?.approved,
    filesChanged: snapshot.git?.filesChanged ?? 0,
    totalTokens: getTotalTokens(snapshot.tokenUsage.total),
    totalCost: Object.entries(snapshot.tokenUsage.byAgent ?? {}).reduce(
      (sum, [agentId, usage]) => sum + estimateCostUSD(agentId, usage),
      0,
    ),
    branch: snapshot.git?.branch ?? '-',
    timestamp: getSnapshotTimestamp(snapshot, modifiedAt),
  };
}

export async function readHistoryList(limit?: number): Promise<HistorySummary[]> {
  const historyDir = getHistoryDir();

  try {
    await access(historyDir, constants.F_OK);
  } catch {
    return [];
  }

  const entries = await readdir(historyDir, { withFileTypes: true });

  const items = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map(async (entry) => {
        const filePath = join(historyDir, entry.name);
        const fileStat = await stat(filePath);
        const raw = await readFile(filePath, 'utf-8');
        const snapshot = parseSnapshot(raw);

        return toHistorySummary(entry.name, fileStat.mtimeMs, snapshot);
      }),
  );

  const sorted = items.sort((left, right) => right.timestamp - left.timestamp);

  return limit === undefined ? sorted : sorted.slice(0, limit);
}

export async function readHistoryEntry(id: string): Promise<ExecutionSnapshot | null> {
  // Path traversal protection
  if (id.includes('/') || id.includes('\\') || id.includes('..')) {
    return null;
  }

  const filePath = join(getHistoryDir(), `${id}.json`);

  try {
    await access(filePath, constants.F_OK);
  } catch {
    return null;
  }

  const raw = await readFile(filePath, 'utf-8');
  return parseSnapshot(raw);
}

export async function readMaxCostPerPush(): Promise<number | undefined> {
  const configPath = getConfigPath();

  try {
    await access(configPath, constants.F_OK);
  } catch {
    return undefined;
  }

  try {
    const raw = JSON.parse(await readFile(configPath, 'utf-8')) as {
      maxCostPerPush?: unknown;
      review?: { maxCostPerPush?: unknown };
      budget?: { perRunLimitUSD?: unknown };
    };

    const candidates = [
      raw.maxCostPerPush,
      raw.review?.maxCostPerPush,
      raw.budget?.perRunLimitUSD,
    ];

    for (const value of candidates) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return value;
      }
    }

    return undefined;
  } catch {
    return undefined;
  }
}
