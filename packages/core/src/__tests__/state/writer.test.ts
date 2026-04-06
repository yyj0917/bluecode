import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { saveSnapshot, loadLatestSnapshot, loadHistory } from '../../state/writer.js';
import { type ExecutionSnapshot } from '../../state/types.js';

describe('state writer', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bluecode-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const mockSnapshot: ExecutionSnapshot = {
    id: 'run-1',
    workflow: {
      name: 'test',
      version: '1',
      description: '',
      trigger: 'manual',
      nodes: [],
      edges: [],
      onFailure: { action: 'block', notify: 'terminal' },
      timeout: 30
    },
    tasks: [],
    nodeTaskMap: {},
    tokenUsage: {
      byAgent: {},
      total: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    },
    timestamp: Date.now()
  };

  it('should save snapshot to latest.json and history/', () => {
    saveSnapshot(mockSnapshot, tempDir);

    const latestPath = path.join(tempDir, '.state', 'latest.json');
    expect(fs.existsSync(latestPath)).toBe(true);

    const historyDir = path.join(tempDir, '.state', 'history');
    const historyFiles = fs.readdirSync(historyDir);
    expect(historyFiles.length).toBe(1);
    expect(historyFiles[0]).toContain('.json');
  });

  it('should load latest snapshot', () => {
    saveSnapshot(mockSnapshot, tempDir);
    const loaded = loadLatestSnapshot(tempDir);
    expect(loaded?.id).toBe('run-1');
  });

  it('should return null if latest.json does not exist', () => {
    const loaded = loadLatestSnapshot(tempDir);
    expect(loaded).toBeNull();
  });

  it('should load history sorted by timestamp and respect limit', () => {
    const s1 = { ...mockSnapshot, id: 'run-1', timestamp: 1000 };
    const s2 = { ...mockSnapshot, id: 'run-2', timestamp: 2000 };
    const s3 = { ...mockSnapshot, id: 'run-3', timestamp: 3000 };

    saveSnapshot(s1, tempDir);
    saveSnapshot(s2, tempDir);
    saveSnapshot(s3, tempDir);

    const history = loadHistory(tempDir);
    expect(history).toHaveLength(3);
    expect(history[0].id).toBe('run-3'); // Newest first

    const limited = loadHistory(tempDir, 2);
    expect(limited).toHaveLength(2);
    expect(limited[0].id).toBe('run-3');
    expect(limited[1].id).toBe('run-2');
  });
});
