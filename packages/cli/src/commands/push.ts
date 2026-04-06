import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  Coordinator,
  buildIndex,
  createCodeReviewerAgent,
  createDiffAnalyzerAgent,
  createDraftPR,
  createPrWriterAgent,
  createRetriever,
  getDefaultReviewFlow,
  getStagedDiff,
  loadWorkflowFromFile,
  prContentSchema,
  reviewResultSchema,
  saveSnapshot,
  type AgentHandler,
  type AgentResult,
  type ExecutionSnapshot,
  type ModelConfig,
  type PRContent,
  type RagIndex,
  type ReviewResult,
  type TokenUsage,
  type WorkflowConfig,
} from '@bluecode/core';
import { ConfigError, loadConfig, type BlueCodeConfig, validateApiKeys } from '../utils/config.js';
import { displayError, displayInfo, displayReviewResult, displayTokenUsage } from '../utils/display.js';

export interface PushOptions {
  pr?: boolean;
  dryRun?: boolean;
  verbose?: boolean;
  testCwd?: string;
}

const ZERO_USAGE: TokenUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

interface DiffSummary {
  summary?: string;
  changes?: Array<{ file?: string; intent?: string }>;
}

function logVerbose(enabled: boolean | undefined, message: string): void {
  if (enabled) {
    displayInfo(message);
  }
}

function toModelConfig(
  model: BlueCodeConfig['models'][string],
  _config: BlueCodeConfig,
): ModelConfig {
  return {
    provider: model.provider,
    modelId: model.modelId,
    purpose: model.purpose,
    maxRetries: 2,
    timeoutMs: 30_000,
  };
}

function buildSearchQuery(input: unknown): string {
  if (typeof input === 'string') {
    return input;
  }

  if (input && typeof input === 'object') {
    const summary = input as DiffSummary;
    return [
      summary.summary ?? '',
      ...(summary.changes?.slice(0, 5).map((change) => change.intent ?? '').filter(Boolean) ?? []),
    ]
      .filter(Boolean)
      .join(' ');
  }

  return JSON.stringify(input);
}

function createRagHandler(ragIndex: RagIndex): AgentHandler {
  const retriever = createRetriever(ragIndex);

  return {
    definition: {
      agentId: 'rag-retriever',
      name: 'RAG Retriever',
      description: 'Retrieves relevant team rules via text search',
      whenToUse: 'When the diff summary needs to be matched against team convention documents',
      modelConfigKey: 'rag-retriever',
      systemPrompt: '',
      source: 'built-in',
      background: false,
      maxRetries: 0,
    },
    async execute(input: unknown): Promise<AgentResult> {
      const startedAt = Date.now();
      const query = buildSearchQuery(input);
      const output = query.length > 0 ? retriever.retrieve(query) : '';

      return {
        status: 'completed',
        output,
        tokenUsage: ZERO_USAGE,
        durationMs: Date.now() - startedAt,
      };
    },
  };
}

function createDryRunHandler(
  agentId: 'diff-analyzer' | 'code-reviewer' | 'pr-writer',
): AgentHandler {
  const definitions = {
    'diff-analyzer': createDiffAnalyzerAgent({
      resolveModelConfig: () => ({ provider: 'none', modelId: 'dry-run' }),
    }).definition,
    'code-reviewer': createCodeReviewerAgent({
      resolveModelConfig: () => ({ provider: 'none', modelId: 'dry-run' }),
    }).definition,
    'pr-writer': createPrWriterAgent({
      resolveModelConfig: () => ({ provider: 'none', modelId: 'dry-run' }),
    }).definition,
  } as const;

  return {
    definition: definitions[agentId],
    async execute(input: unknown): Promise<AgentResult> {
      const startedAt = Date.now();

      if (agentId === 'diff-analyzer') {
        return {
          status: 'completed',
          output: {
            summary: 'Dry run diff summary',
            changes: [{ file: 'dry-run.ts', intent: 'Verify push workflow wiring' }],
            inputPreview: typeof input === 'string' ? input.slice(0, 200) : input,
          },
          tokenUsage: ZERO_USAGE,
          durationMs: Date.now() - startedAt,
        };
      }

      if (agentId === 'code-reviewer') {
        return {
          status: 'completed',
          output: {
            approved: true,
            summary: 'Dry run: review execution skipped.',
            feedbacks: [],
          } satisfies ReviewResult,
          tokenUsage: ZERO_USAGE,
          durationMs: Date.now() - startedAt,
        };
      }

      return {
        status: 'completed',
        output: {
          title: 'chore: dry-run push flow',
          body: '## Summary\n\nDry run only.\n\n## Changes\n\n- Verified CLI push workflow wiring.\n\n## Test Plan\n\n- Run `bluecode push --dry-run`',
        } satisfies PRContent,
        tokenUsage: ZERO_USAGE,
        durationMs: Date.now() - startedAt,
      };
    },
  };
}

function buildAgentRegistry(
  config: BlueCodeConfig,
  ragIndex: RagIndex,
  options: PushOptions,
): Map<string, AgentHandler> {
  const resolveModelConfig = (key: string): ModelConfig => {
    const model = config.models[key];
    if (!model) {
      throw new Error(`config.json에 모델 '${key}'가 정의되지 않았습니다.`);
    }

    return toModelConfig(model, config);
  };

  const registry = new Map<string, AgentHandler>();

  registry.set(
    'diff-analyzer',
    options.dryRun
      ? createDryRunHandler('diff-analyzer')
      : createDiffAnalyzerAgent({ resolveModelConfig }),
  );
  registry.set('rag-retriever', createRagHandler(ragIndex));
  registry.set(
    'code-reviewer',
    options.dryRun
      ? createDryRunHandler('code-reviewer')
      : createCodeReviewerAgent({ resolveModelConfig }),
  );
  registry.set(
    'pr-writer',
    options.dryRun ? createDryRunHandler('pr-writer') : createPrWriterAgent({ resolveModelConfig }),
  );

  return registry;
}

function extractReviewResult(raw: unknown): ReviewResult | null {
  const parsed = reviewResultSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function extractPrContent(raw: unknown): PRContent | null {
  const parsed = prContentSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function collectTokenUsage(coordinator: Coordinator): {
  byAgent: Record<string, TokenUsage>;
  total: TokenUsage;
} {
  const byAgent: Record<string, TokenUsage> = {};
  const total: TokenUsage = { ...ZERO_USAGE };

  for (const task of coordinator.taskRunner.getAll().values()) {
    const usage = task.tokenUsage;
    if (!usage) {
      continue;
    }

    const normalized: TokenUsage = {
      input_tokens: usage.input_tokens ?? 0,
      output_tokens: usage.output_tokens ?? 0,
      cache_read_input_tokens:
        'cache_read_input_tokens' in usage && typeof usage.cache_read_input_tokens === 'number'
          ? usage.cache_read_input_tokens
          : 0,
      cache_creation_input_tokens:
        'cache_creation_input_tokens' in usage &&
        typeof usage.cache_creation_input_tokens === 'number'
          ? usage.cache_creation_input_tokens
          : 0,
    };

    const current = byAgent[task.agentId] ?? { ...ZERO_USAGE };
    byAgent[task.agentId] = {
      input_tokens: current.input_tokens + normalized.input_tokens,
      output_tokens: current.output_tokens + normalized.output_tokens,
      cache_read_input_tokens: current.cache_read_input_tokens + normalized.cache_read_input_tokens,
      cache_creation_input_tokens:
        current.cache_creation_input_tokens + normalized.cache_creation_input_tokens,
    };

    total.input_tokens += normalized.input_tokens;
    total.output_tokens += normalized.output_tokens;
    total.cache_read_input_tokens += normalized.cache_read_input_tokens;
    total.cache_creation_input_tokens += normalized.cache_creation_input_tokens;
  }

  return { byAgent, total };
}

function getCurrentBranch(cwd: string): string {
  const branch = execFileSync('git', ['branch', '--show-current'], {
    cwd,
    encoding: 'utf-8',
  }).trim();

  if (branch.length === 0) {
    throw new Error('현재 브랜치 이름을 확인할 수 없습니다.');
  }

  return branch;
}

function createExecutionSnapshot(params: {
  coordinator: Coordinator;
  workflow: WorkflowConfig;
  reviewResult?: ReviewResult;
  tokenUsage: { byAgent: Record<string, TokenUsage>; total: TokenUsage };
}): ExecutionSnapshot {
  const taskMap = params.coordinator.taskRunner.getAll();
  const tasks = Array.from(taskMap.values()).map((task) => ({
    id: task.id,
    agentId: task.agentId,
    status: task.status,
    startedAt: task.startedAt,
    completedAt: task.completedAt,
    output: task.output,
    error: task.error,
  }));

  return {
    id: randomUUID(),
    workflow: params.workflow,
    tasks,
    tokenUsage: params.tokenUsage,
    reviewResult: params.reviewResult,
    timestamp: Date.now(),
  };
}

export async function runPush(options: PushOptions): Promise<void> {
  const cwd = options.testCwd ?? process.cwd();

  try {
    // 1. config 로드 (loadConfig)
    logVerbose(options.verbose, 'Loading config');
    const config = loadConfig(cwd);

    const invalidApiKeys = validateApiKeys(config);
    if (invalidApiKeys.length > 0 && !options.dryRun) {
      throw new Error(`API 키가 설정되지 않았습니다: ${invalidApiKeys.join(', ')}`);
    }

    // 2. RAG 인덱스 빌드 (buildIndex)
    logVerbose(options.verbose, 'Building RAG index');
    const ragIndex = await buildIndex(cwd);
    logVerbose(options.verbose, `Indexed ${ragIndex.documents.length} documents`);

    // 3. git diff 추출 (getStagedDiff) → 없으면 "No staged changes" 출력 후 return
    logVerbose(options.verbose, 'Loading git diff');
    const diff = await getStagedDiff(cwd);
    if (diff.trim().length === 0) {
      console.log('No staged changes');
      return;
    }

    // 4. 워크플로우 로드 (loadWorkflowFromFile 또는 getDefaultReviewFlow)
    const workflowPath = join(cwd, '.bluecode', 'workflows', 'review-flow.json');
    const workflow = options.dryRun
      ? getDefaultReviewFlow()
      : loadWorkflowFromFile(workflowPath);
    logVerbose(options.verbose, `Workflow: ${workflow.name}@${workflow.version}`);

    // 5. Coordinator 생성 + 실행
    //    - 에이전트들: diffAnalyzer, codeReviewer, prWriter
    //    - RAG retriever는 coordinator 안에서 diff-analyzer 결과로 검색
    const registry = buildAgentRegistry(config, ragIndex, options);
    const bluecodeDir = join(cwd, '.bluecode');

    const coordinator = new Coordinator({
      resolveHandler: (agentId) => {
        const handler = registry.get(agentId);
        if (!handler) {
          throw new Error(`등록되지 않은 에이전트: ${agentId}`);
        }

        return handler;
      },
      saveSnapshot: async (snapshot) => {
        try {
          const executionSnapshot = transformWorkflowToSnapshot(snapshot);
          saveSnapshot(executionSnapshot, bluecodeDir);
        } catch (err) {
          if (options.verbose) {
            console.warn('[push] Failed to save state snapshot', err);
          }
        }
      },
    });

    const run = await coordinator.run(workflow, {
      initialResults: {
        'git-diff': diff,
      },
    });

    const reviewResult = extractReviewResult(run.results['review-result']) ?? undefined;
    const tokenUsage = collectTokenUsage(coordinator);
    saveSnapshot(
      createExecutionSnapshot({
        coordinator,
        workflow,
        reviewResult,
        tokenUsage,
      }),
      join(cwd, '.bluecode'),
    );

    if (run.status === 'failed') {
      throw new Error(run.error ?? '워크플로우 실행 실패');
    }

    // 6. 결과 처리:
    //    - ReviewResult 추출
    //    - displayReviewResult() 호출
    //    - rejected면 process.exit(1)
    if (!reviewResult) {
      throw new Error('ReviewResult를 추출할 수 없습니다.');
    }

    displayReviewResult(reviewResult);

    let exitCode = reviewResult.approved ? 0 : 1;

    // 7. --pr 플래그 있고 approved면:
    //    - createDraftPR() 호출
    //    - PR URL 출력
    if (options.pr && reviewResult.approved) {
      const prContent = extractPrContent(run.results['pr-content']);

      if (!prContent) {
        displayInfo('PR content was not generated.');
      } else if (options.dryRun) {
        displayInfo('Dry run: skipping draft PR creation');
      } else {
        const branch = getCurrentBranch(cwd);
        const pr = await createDraftPR({
          title: prContent.title,
          body: prContent.body,
          branch,
        });
        displayInfo(`Draft PR created: ${pr.url}`);
      }
    }

    // 8. displayTokenUsage() 호출
    displayTokenUsage(tokenUsage);

    if (exitCode !== 0) {
      process.exit(exitCode);
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      displayError(error.message);
      if (error.hint) {
        displayInfo(error.hint);
      }
    } else if (error instanceof Error) {
      displayError(error.message);
    } else {
      displayError(String(error));
    }

    process.exit(1);
  }
}
