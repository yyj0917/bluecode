import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, mkdir, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInit } from '../commands/init';
import * as promptModule from '../utils/prompt';
import * as loggerModule from '../utils/logger';
import { configJsonTemplate } from '../templates/config';
import { reviewFlowTemplate } from '../templates/review-flow';

vi.mock('../utils/prompt', () => ({
  prompt: vi.fn(),
}));

vi.mock('../utils/logger', () => ({
  info: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  hint: vi.fn(),
  spinner: vi.fn(() => ({
    start: vi.fn(),
    succeed: vi.fn(),
    fail: vi.fn(),
  })),
}));

describe('bluecode init command', () => {
  let tempDir: string;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'bluecode-test-'));
    vi.clearAllMocks();
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    vi.mocked(promptModule.prompt).mockResolvedValue('');
  });

  afterEach(async () => {
    exitSpy.mockRestore();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('should initialize .bluecode/ structure in an empty directory', async () => {
    await runInit({}, tempDir);

    const bluecodePath = resolve(tempDir, '.bluecode');
    const files = [
      'BLUECODE.md',
      'config.json',
      'rules/typescript.md',
      'docs/README.md',
      'workflows/review-flow.json',
    ];

    for (const file of files) {
      const filePath = join(bluecodePath, file);
      await expect(access(filePath)).resolves.toBeUndefined();
    }
  });

  it('should warn and exit if .bluecode/ already exists without --force', async () => {
    await mkdir(join(tempDir, '.bluecode'));

    await runInit({}, tempDir);

    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(vi.mocked(loggerModule.warn)).toHaveBeenCalledWith(
      expect.stringContaining('.bluecode/ 폴더가 이미 존재합니다.'),
    );
  });

  it('should re-initialize if --force is used and user confirms', async () => {
    await mkdir(join(tempDir, '.bluecode'));
    vi.mocked(promptModule.prompt).mockResolvedValue('y');

    await runInit({ force: true }, tempDir);

    expect(exitSpy).not.toHaveBeenCalled();
    const bluecodeMdPath = resolve(tempDir, '.bluecode', 'BLUECODE.md');
    await expect(access(bluecodeMdPath)).resolves.toBeUndefined();
  });

  it('should create a valid config.json', async () => {
    await runInit({}, tempDir);

    const configPath = resolve(tempDir, '.bluecode', 'config.json');
    const content = await readFile(configPath, 'utf-8');

    let parsedContent!: Record<string, unknown>;
    expect(() => {
      parsedContent = JSON.parse(content);
    }).not.toThrow();

    expect(parsedContent.version).toBe(JSON.parse(configJsonTemplate).version);
  });

  it('should create a valid review-flow.json', async () => {
    await runInit({}, tempDir);

    const flowPath = resolve(tempDir, '.bluecode', 'workflows', 'review-flow.json');
    const content = await readFile(flowPath, 'utf-8');

    let parsedContent!: Record<string, unknown>;
    expect(() => {
      parsedContent = JSON.parse(content);
    }).not.toThrow();

    expect(parsedContent.name).toBe(JSON.parse(reviewFlowTemplate).name);
  });

  it('should add config.json to .gitignore in a git repo', async () => {
    await mkdir(join(tempDir, '.git'));

    await runInit({}, tempDir);

    const gitignorePath = resolve(tempDir, '.gitignore');
    const content = await readFile(gitignorePath, 'utf-8');
    expect(content).toContain('.bluecode/config.json');
  });
});
