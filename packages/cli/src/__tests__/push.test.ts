import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as core from '@bluecode/core';
import * as configUtils from '../utils/config.js';
import * as displayUtils from '../utils/display.js';
import { runPush } from '../commands/push.js';
import { execFileSync } from 'node:child_process';

// Mock core functions
vi.mock('@bluecode/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@bluecode/core')>();
  return {
    ...actual,
    getStagedDiff: vi.fn(),
    buildIndex: vi.fn(),
    createRetriever: vi.fn(),
    getDefaultReviewFlow: vi.fn(),
    loadWorkflowFromFile: vi.fn(),
    createDraftPR: vi.fn(),
    // We'll let Coordinator run normally but mock the handlers in registry
    createDiffAnalyzerAgent: vi.fn(),
    createCodeReviewerAgent: vi.fn(),
    createPrWriterAgent: vi.fn(),
  };
});

// Mock CLI utils
vi.mock('../utils/config.js', () => ({
  loadConfig: vi.fn(),
  validateApiKeys: vi.fn().mockReturnValue([]),
  ConfigError: class extends Error { hint = 'hint'; },
}));

vi.mock('../utils/display.js', () => ({
  displayError: vi.fn(),
  displayInfo: vi.fn(),
  displayReviewResult: vi.fn(),
  displayTokenUsage: vi.fn(),
  displaySpinner: vi.fn().mockReturnValue({ stop: vi.fn() }),
}));

// Mock child_process
vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(),
}));

// Mock process.exit
const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

describe('runPush', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(execFileSync).mockReturnValue('main' as any);
  });

  const mockConfig: configUtils.BlueCodeConfig = {
    version: '1.0.0',
    models: {
      'diff-analyzer': { provider: 'anthropic', modelId: 'haiku' },
      'code-reviewer': { provider: 'anthropic', modelId: 'sonnet' },
      'pr-writer': { provider: 'anthropic', modelId: 'sonnet' },
    },
    apiKeys: { anthropic: 'sk-test' },
    review: { blockOnFailure: true, severityThreshold: 'warning', maxTokensPerReview: 8000 },
    pr: { draft: true, platform: 'github', labels: [] },
  };

  const mockRagIndex: core.RagIndex = {
    documents: [],
    chunks: [],
    createdAt: new Date().toISOString(),
  };

  const mockWorkflow: core.WorkflowConfig = {
    name: 'test-flow',
    version: '1.0.0',
    description: '',
    trigger: 'pre-push',
    nodes: [
      { id: 'diff-analyzer', agent: 'diff-analyzer', input: { source: 'git-diff' }, output: 'diff-summary', dependsOn: [] },
      { id: 'code-reviewer', agent: 'code-reviewer', input: { source: 'diff-summary' }, output: 'review-result', dependsOn: ['diff-analyzer'] },
      { id: 'pr-writer', agent: 'pr-writer', input: { source: 'review-result' }, output: 'pr-content', dependsOn: ['code-reviewer'], condition: { field: 'review-result.approved', equals: true } },
    ],
    edges: [],
    onFailure: { action: 'block' },
    timeout: 300,
  };

  it('should run successfully when approved', async () => {
    vi.mocked(configUtils.loadConfig).mockReturnValue(mockConfig);
    vi.mocked(core.buildIndex).mockResolvedValue(mockRagIndex);
    vi.mocked(core.getStagedDiff).mockResolvedValue('diff content');
    vi.mocked(core.getDefaultReviewFlow).mockReturnValue(mockWorkflow);
    vi.mocked(core.loadWorkflowFromFile).mockReturnValue(mockWorkflow);

    // Mock Agents to return successful results
    const createMockHandler = (agentId: string, output: any) => ({
      definition: { agentId } as any,
      execute: vi.fn().mockResolvedValue({
        status: 'completed',
        output,
        tokenUsage: { input_tokens: 10, output_tokens: 5 },
        durationMs: 100,
      }),
    });

    vi.mocked(core.createDiffAnalyzerAgent).mockReturnValue(createMockHandler('diff-analyzer', { summary: 'summary' }) as any);
    vi.mocked(core.createCodeReviewerAgent).mockReturnValue(createMockHandler('code-reviewer', { approved: true, summary: 'Ok', feedbacks: [] }) as any);
    vi.mocked(core.createPrWriterAgent).mockReturnValue(createMockHandler('pr-writer', { title: 'T', body: 'B' }) as any);

    await runPush({});

    expect(displayUtils.displayReviewResult).toHaveBeenCalledWith(expect.objectContaining({ approved: true }));
    expect(displayUtils.displayTokenUsage).toHaveBeenCalled();
    expect(mockExit).not.toHaveBeenCalled();
  });

  it('should exit with 1 when rejected', async () => {
    vi.mocked(configUtils.loadConfig).mockReturnValue(mockConfig);
    vi.mocked(core.buildIndex).mockResolvedValue(mockRagIndex);
    vi.mocked(core.getStagedDiff).mockResolvedValue('diff content');
    vi.mocked(core.loadWorkflowFromFile).mockReturnValue(mockWorkflow);

    const createMockHandler = (agentId: string, output: any) => ({
      definition: { agentId } as any,
      execute: vi.fn().mockResolvedValue({
        status: 'completed',
        output,
        tokenUsage: { input_tokens: 10, output_tokens: 5 },
        durationMs: 100,
      }),
    });

    vi.mocked(core.createDiffAnalyzerAgent).mockReturnValue(createMockHandler('diff-analyzer', { summary: 'summary' }) as any);
    vi.mocked(core.createCodeReviewerAgent).mockReturnValue(createMockHandler('code-reviewer', { approved: false, summary: 'Bad', feedbacks: [] }) as any);

    await runPush({});

    expect(displayUtils.displayReviewResult).toHaveBeenCalledWith(expect.objectContaining({ approved: false }));
    expect(mockExit).toHaveBeenCalledWith(1);
  });

  it('should show "No staged changes" and exit 0 when diff is empty', async () => {
    vi.mocked(configUtils.loadConfig).mockReturnValue(mockConfig);
    vi.mocked(core.buildIndex).mockResolvedValue(mockRagIndex);
    vi.mocked(core.getStagedDiff).mockResolvedValue('');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    
    await runPush({});

    expect(logSpy).toHaveBeenCalledWith('No staged changes');
    expect(mockExit).not.toHaveBeenCalled();
  });

  it('should display error if config loading fails', async () => {
    vi.mocked(configUtils.loadConfig).mockImplementation(() => {
      throw new configUtils.ConfigError('No config');
    });

    await runPush({});

    expect(displayUtils.displayError).toHaveBeenCalledWith('No config');
    expect(mockExit).toHaveBeenCalledWith(1);
  });

  it('should create draft PR when --pr flag is provided and approved', async () => {
    vi.mocked(configUtils.loadConfig).mockReturnValue(mockConfig);
    vi.mocked(core.buildIndex).mockResolvedValue(mockRagIndex);
    vi.mocked(core.getStagedDiff).mockResolvedValue('diff');
    vi.mocked(core.loadWorkflowFromFile).mockReturnValue(mockWorkflow);
    vi.mocked(core.createDraftPR).mockResolvedValue({ url: 'http://pr.url' });

    const createMockHandler = (agentId: string, output: any) => ({
      definition: { agentId } as any,
      execute: vi.fn().mockResolvedValue({
        status: 'completed',
        output,
        tokenUsage: { input_tokens: 1, output_tokens: 1 },
        durationMs: 1,
      }),
    });

    vi.mocked(core.createDiffAnalyzerAgent).mockReturnValue(createMockHandler('diff-analyzer', { summary: 'S', changes: [] }) as any);
    vi.mocked(core.createCodeReviewerAgent).mockReturnValue(createMockHandler('code-reviewer', { approved: true, summary: 'Ok', feedbacks: [] }) as any);
    vi.mocked(core.createPrWriterAgent).mockReturnValue(createMockHandler('pr-writer', { title: 'T', body: 'B' }) as any);

    await runPush({ pr: true });

    expect(core.createDraftPR).toHaveBeenCalledWith(expect.objectContaining({
      title: 'T',
      body: 'B',
      branch: 'main',
    }));
    expect(displayUtils.displayInfo).toHaveBeenCalledWith(expect.stringContaining('http://pr.url'));
  });

  it('should use dry-run logic when --dry-run is provided', async () => {
    vi.mocked(configUtils.loadConfig).mockReturnValue(mockConfig);
    vi.mocked(core.buildIndex).mockResolvedValue(mockRagIndex);
    vi.mocked(core.getStagedDiff).mockResolvedValue('diff');
    vi.mocked(core.getDefaultReviewFlow).mockReturnValue(mockWorkflow);

    // In push.ts, buildAgentRegistry checks options.dryRun and uses createDryRunHandler
    // createDryRunHandler internally calls the real factory but with provider: 'none'.
    vi.mocked(core.createDiffAnalyzerAgent).mockReturnValue({ definition: { agentId: 'diff-analyzer' } } as any);
    vi.mocked(core.createCodeReviewerAgent).mockReturnValue({ definition: { agentId: 'code-reviewer' } } as any);
    vi.mocked(core.createPrWriterAgent).mockReturnValue({ definition: { agentId: 'pr-writer' } } as any);

    await runPush({ dryRun: true });

    expect(displayUtils.displayReviewResult).toHaveBeenCalledWith(expect.objectContaining({
      summary: expect.stringContaining('Dry run'),
    }));
    
    expect(core.createDraftPR).not.toHaveBeenCalled();
  });
});
