# Phase 4: `bluecode push` CLI 명령어 설계

> 모든 core 모듈을 연결하는 CLI 진입점 — config 로딩부터 리뷰 결과 출력까지

---

## 1. 전체 흐름도

```
bluecode push [--pr] [--verbose]
  │
  │  ┌──────────────────── 사전 검증 ────────────────────┐
  │  │                                                   │
  ├─ 1. loadConfig(cwd)                                  │
  │     ├─ .bluecode/config.json 존재 확인               │
  │     ├─ Zod 스키마 검증                               │
  │     ├─ API 키 환경변수 치환 (${VAR} → process.env)   │
  │     └→ BlueCodeConfig 객체                           │
  │                                                      │
  ├─ 2. validatePrerequisites(cwd)                       │
  │     ├─ Git 저장소 확인                               │
  │     ├─ .bluecode/ 폴더 존재 확인                     │
  │     └─ API 키 유효성 확인 (빈 문자열/미치환 감지)    │
  │  └──────────────────────────────────────────────────┘
  │
  │  ┌──────────────────── 데이터 준비 ──────────────────┐
  │  │                                                   │
  ├─ 3. getStagedDiff(cwd)                               │
  │     └→ 빈 문자열이면 "변경사항 없음" 출력 후 exit 0  │
  │                                                      │
  ├─ 4. buildIndex(cwd)                                  │
  │     └→ .bluecode/rules/, .bluecode/docs/ 인덱싱      │
  │                                                      │
  ├─ 5. resolveWorkflow(cwd)                             │
  │     ├─ .bluecode/workflows/review-flow.json 시도     │
  │     └─ 없으면 getDefaultReviewFlow() 폴백            │
  │  └──────────────────────────────────────────────────┘
  │
  │  ┌──────────────────── 워크플로우 실행 ──────────────┐
  │  │                                                   │
  ├─ 6. buildAgentRegistry(config, ragIndex)             │
  │     ├─ diff-analyzer  → createAgentHandler(def, deps)│
  │     ├─ rag-retriever  → createRagRetrieverHandler()  │
  │     ├─ code-reviewer  → createAgentHandler(def, deps)│
  │     └─ pr-writer      → createAgentHandler(def, deps)│
  │                                                      │
  ├─ 7. Coordinator.run(workflow, { initialResults })    │
  │     ├─ Layer 0: diff-analyzer                        │
  │     ├─ Layer 1: rag-retriever                        │
  │     ├─ Layer 2: code-reviewer                        │
  │     └─ Layer 3: pr-writer (조건부)                   │
  │  └──────────────────────────────────────────────────┘
  │
  │  ┌──────────────────── 결과 처리 ────────────────────┐
  │  │                                                   │
  ├─ 8. 결과 분기                                        │
  │     ├─ WorkflowRun.status === 'failed'               │
  │     │   └→ renderWorkflowError() + exit 1            │
  │     ├─ review-result.approved === false               │
  │     │   └→ renderReviewFeedback() + exit 1           │
  │     └─ review-result.approved === true                │
  │         ├→ renderSuccess()                           │
  │         ├→ --pr 플래그 시 createDraftPR()            │
  │         └→ exit 0                                    │
  │                                                      │
  ├─ 9. renderTokenUsage(workflowRun)                    │
  │     └→ 에이전트별 토큰 소비 + 총 비용 출력          │
  │  └──────────────────────────────────────────────────┘
```

---

## 2. 파일별 설계

---

### 2.1 `packages/cli/src/commands/push.ts`

> push 명령어 핸들러 — 전체 파이프라인의 오케스트레이션

**의존하는 기존 모듈:**

| 모듈                         | 사용하는 export                              |
|------------------------------|----------------------------------------------|
| `@bluecode/core` swarm       | `Coordinator`, `CoordinatorDeps`, `WorkflowRun` |
| `@bluecode/core` agents      | `diffAnalyzerAgent`, `codeReviewerAgent`, `prWriterAgent`, `ragRetrieverAgent` |
| `@bluecode/core` swarm       | `createAgentHandler`, `AgentRunnerDeps`       |
| `@bluecode/core` git         | `getStagedDiff`, `createPullRequest`         |
| `@bluecode/core` rag         | `buildIndex`, `createRetriever`              |
| `@bluecode/core` models      | `ModelConfig`, `TokenUsage`                  |
| `@bluecode/core` workflows   | `getDefaultReviewFlow`, `loadWorkflowFromFile` |
| `../utils/config`            | `loadConfig`, `resolveApiKey`                |
| `../utils/display`           | `renderSuccess`, `renderReviewFeedback`, ...  |
| `../utils/logger`            | `info`, `error`, `warn`, `success`, `spinner` |

**인터페이스:**

```typescript
interface PushOptions {
  /** Draft PR 자동 생성 여부 (기본 false) */
  pr?: boolean;
  /** 상세 출력 모드 — 각 에이전트 실행 과정 표시 */
  verbose?: boolean;
  /** 테스트용 cwd 오버라이드 */
  testCwd?: string;
}

/**
 * bluecode push 명령어의 메인 핸들러.
 *
 * 이 함수는 process.exit()을 직접 호출합니다:
 * - exit 0: 리뷰 통과 또는 변경사항 없음
 * - exit 1: 리뷰 실패 또는 시스템 에러
 */
export async function runPush(options: PushOptions): Promise<void>;
```

**실행 흐름 (의사코드):**

```typescript
export async function runPush(options: PushOptions): Promise<void> {
  const cwd = options.testCwd ?? process.cwd();

  // ── Phase 1: 사전 검증 ──────────────────────────────────────────────

  const config = loadConfig(cwd);
  // 실패 시 loadConfig 내부에서 에러 출력 + 안내 메시지

  validatePrerequisites(cwd, config);
  // Git 저장소, .bluecode/, API 키 확인

  // ── Phase 2: 데이터 준비 ────────────────────────────────────────────

  const rawDiff = await getStagedDiff(cwd);
  if (rawDiff.trim().length === 0) {
    info('스테이징된 변경사항이 없습니다.');
    hint('git add <파일>로 변경사항을 스테이징한 후 다시 시도하세요.');
    process.exit(0);
  }

  const spin = spinner('리뷰 준비 중...');

  const ragIndex = await buildIndex(cwd);
  const workflow = resolveWorkflow(cwd);

  spin.text = '에이전트 초기화 중...';

  // ── Phase 3: 에이전트 레지스트리 구성 ───────────────────────────────

  const registry = buildAgentRegistry(cwd, config, ragIndex);

  // ── Phase 4: Coordinator 실행 ───────────────────────────────────────

  spin.text = '코드 리뷰 실행 중...';

  const coordinator = new Coordinator({
    resolveHandler: (agentId) => {
      const handler = registry.get(agentId);
      if (!handler) throw new Error(`등록되지 않은 에이전트: ${agentId}`);
      return handler;
    },
    saveSnapshot: async (snapshot) => {
      await writeSnapshot(cwd, snapshot);
    },
  });

  const run = await coordinator.run(workflow, {
    initialResults: { 'git-diff': rawDiff },
  });

  spin.stop();

  // ── Phase 5: 결과 처리 ──────────────────────────────────────────────

  if (run.status === 'failed') {
    renderWorkflowError(run);
    renderTokenUsage(run, coordinator.taskRunner);
    process.exit(1);
  }

  const reviewResult = extractReviewResult(run);

  if (reviewResult !== null && !reviewResult.approved) {
    renderReviewFeedback(reviewResult, config.review.severityThreshold);
    renderTokenUsage(run, coordinator.taskRunner);
    process.exit(1);
  }

  renderSuccess(reviewResult);

  // PR 생성 (옵션)
  if (options.pr && run.results['pr-content']) {
    await handlePrCreation(cwd, config, run);
  }

  renderTokenUsage(run, coordinator.taskRunner);
  process.exit(0);
}
```

**핵심 내부 함수:**

```typescript
/**
 * 워크플로우 로드 — JSON 파일 우선, 없으면 기본값.
 */
function resolveWorkflow(cwd: string): WorkflowConfig {
  const jsonPath = join(cwd, '.bluecode', 'workflows', 'review-flow.json');
  return loadWorkflowFromFile(jsonPath);
}

/**
 * 4개 에이전트의 AgentHandler를 생성하여 Map에 등록.
 *
 * - diff-analyzer, code-reviewer, pr-writer: createAgentHandler()로 LLM 연동
 * - rag-retriever: buildIndex + createRetriever를 클로저로 캡처한 커스텀 핸들러
 */
function buildAgentRegistry(
  cwd: string,
  config: BlueCodeConfig,
  ragIndex: RagIndex,
): Map<string, AgentHandler> {
  const resolveModelConfig = (key: string): ModelConfig => {
    const model = config.models[key];
    if (!model) throw new Error(`config.json에 모델 '${key}'가 정의되지 않았습니다.`);
    return toModelConfig(model, config);
  };

  const deps: AgentRunnerDeps = { resolveModelConfig };
  const registry = new Map<string, AgentHandler>();

  // LLM 에이전트 — createAgentHandler로 AgentDefinition → AgentHandler 변환
  registry.set('diff-analyzer', createAgentHandler(diffAnalyzerAgent.definition, deps));
  registry.set('code-reviewer', createAgentHandler(codeReviewerAgent.definition, deps));
  registry.set('pr-writer', createAgentHandler(prWriterAgent.definition, deps));

  // RAG 에이전트 — LLM 불필요, fuse.js 기반 커스텀 핸들러
  registry.set('rag-retriever', createRagHandler(ragIndex));

  return registry;
}

/**
 * RAG Retriever 핸들러 생성.
 *
 * LLM을 호출하지 않고 fuse.js 인덱스에서 직접 검색.
 * - input: DiffSummary 객체 또는 문자열
 * - output: formatAsContext() 결과 문자열
 */
function createRagHandler(ragIndex: RagIndex): AgentHandler {
  const retriever = createRetriever(ragIndex);

  return {
    definition: ragRetrieverAgent.definition,
    async execute(input: unknown): Promise<AgentResult> {
      const startedAt = Date.now();
      const query = buildSearchQuery(input);
      const context = query.length > 0 ? retriever.retrieve(query) : '';
      return {
        status: 'completed',
        output: context,
        tokenUsage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        durationMs: Date.now() - startedAt,
      };
    },
  };
}

/**
 * DiffSummary 또는 문자열에서 검색 쿼리를 구성.
 */
function buildSearchQuery(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object' && 'overallSummary' in input) {
    const s = input as { overallSummary: string; files?: { intent: string }[] };
    return [s.overallSummary, ...(s.files?.slice(0, 5).map(f => f.intent) ?? [])].join(' ');
  }
  return JSON.stringify(input);
}

/**
 * WorkflowRun.results에서 ReviewResult를 타입 안전하게 추출.
 * 결과가 없거나 타입 검증 실패 시 null.
 */
function extractReviewResult(run: WorkflowRun): ReviewResult | null {
  const raw = run.results['review-result'];
  if (raw === null || raw === undefined) return null;
  const parsed = reviewResultSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * config.json의 모델 정의를 core ModelConfig로 변환.
 * provider별 API 키를 환경변수에서 해석하여 주입.
 */
function toModelConfig(
  model: BlueCodeConfig['models'][string],
  config: BlueCodeConfig,
): ModelConfig {
  return {
    provider: model.provider,
    modelId: model.modelId,
    maxRetries: 2,
    timeoutMs: 30_000,
  };
}

/**
 * --pr 플래그 시 PR 생성 처리.
 */
async function handlePrCreation(
  cwd: string,
  config: BlueCodeConfig,
  run: WorkflowRun,
): Promise<void> {
  const prContent = run.results['pr-content'] as PrContent | undefined;
  if (!prContent) {
    warn('PR 내용이 생성되지 않았습니다. (리뷰에서 조건 미충족)');
    return;
  }

  const prSpin = spinner('Draft PR 생성 중...');
  try {
    const prUrl = await createDraftPR(cwd, config, prContent);
    prSpin.succeed(`Draft PR 생성 완료: ${prUrl}`);
  } catch (err) {
    prSpin.fail('PR 생성 실패');
    warn(err instanceof Error ? err.message : String(err));
  }
}

/**
 * 스냅샷을 .bluecode/state.json에 저장.
 */
async function writeSnapshot(
  cwd: string,
  snapshot: WorkflowSnapshot,
): Promise<void> {
  const statePath = join(cwd, '.bluecode', 'state.json');
  await writeFileSafe(statePath, JSON.stringify(snapshot, null, 2));
}
```

**`Coordinator.run()` 확장 요구사항:**

현재 `Coordinator.run(config)` 시그니처를 확장하여 외부 입력(git diff)을 `results`에 주입해야 한다.

```typescript
// 현재 시그니처
async run(config: WorkflowConfig): Promise<WorkflowRun>

// 필요한 확장
interface CoordinatorRunOptions {
  initialResults?: Record<string, unknown>;
}
async run(config: WorkflowConfig, options?: CoordinatorRunOptions): Promise<WorkflowRun>

// 변경 지점 (coordinator.ts L189-196)
const workflowRun: WorkflowRun = {
  // ...
  results: { ...options?.initialResults },  // 기존: {}
  // ...
};
```

이 변경은 기존 테스트에 영향을 주지 않는다 (`options`가 undefined이면 `results: {}`와 동일).

**에러 케이스 매트릭스:**

| 단계            | 에러 상황                      | 사용자에게 보이는 메시지                                           | exit code |
|-----------------|--------------------------------|-------------------------------------------------------------------|-----------|
| config 로드     | config.json 없음               | `.bluecode/config.json을 찾을 수 없습니다. bluecode init을 먼저 실행하세요.` | 1 |
| config 로드     | JSON 파싱 실패                 | `config.json 파싱 에러: <Zod 에러 메시지>`                        | 1 |
| config 로드     | API 키 미설정                  | `API 키가 설정되지 않았습니다. config.json 또는 환경변수를 확인하세요.` | 1 |
| 사전 검증       | Git 저장소 아님                | `Git 저장소가 아닙니다. git init 후 다시 시도하세요.`              | 1 |
| 사전 검증       | .bluecode/ 없음                | `.bluecode/ 폴더가 없습니다. bluecode init을 먼저 실행하세요.`     | 1 |
| diff 추출       | git 명령 실패                  | `git diff 실행 실패: <에러 메시지>`                                | 1 |
| diff 추출       | 변경사항 없음                  | `스테이징된 변경사항이 없습니다.`                                  | 0 |
| RAG 인덱스      | rules/ 폴더 비어있음           | (경고만 출력, 계속 진행)                                           | - |
| 워크플로우      | JSON 파싱 실패                 | `review-flow.json 파싱 실패, 기본 워크플로우를 사용합니다.`       | - |
| Coordinator     | 순환 의존성                    | `워크플로우 설정 에러: Circular dependency detected`                | 1 |
| Coordinator     | 에이전트 핸들러 없음           | `등록되지 않은 에이전트: <agentId>`                                | 1 |
| Coordinator     | 타임아웃                       | `워크플로우 타임아웃 (300초 초과)`                                 | 1 |
| LLM 호출        | API 인증 실패 (401)            | `API 인증 실패. API 키를 확인하세요.`                              | 1 |
| LLM 호출        | 요금 한도 (429)                | `API 요청 한도 초과. 잠시 후 다시 시도하세요.`                     | 1 |
| LLM 호출        | 서버 에러 (500/529)            | `API 서버 에러. 재시도 후에도 실패했습니다.`                       | 1 |
| 리뷰 결과       | JSON 파싱 실패                 | `리뷰 결과를 파싱할 수 없습니다. 원본 출력을 표시합니다.`          | 1 |
| PR 생성         | GitHub 토큰 없음               | `GitHub 토큰이 설정되지 않았습니다.`                               | - (경고) |
| PR 생성         | API 에러 (422)                 | `PR 생성 실패: <GitHub API 에러>`                                  | - (경고) |

---

### 2.2 `packages/cli/src/utils/config.ts`

> config.json 로더 — 파일 읽기, Zod 검증, 환경변수 치환

**인터페이스:**

```typescript
import { z } from 'zod';

// ─── 스키마 (cli/templates/config.ts의 configSchema를 re-export하거나 확장) ──

/**
 * config.json의 완전한 Zod 스키마.
 * templates/config.ts의 configSchema와 동일한 구조이나,
 * 로딩 시 환경변수 치환 후 검증하는 용도로 별도 관리.
 */
export const blueCodeConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.string(),
  models: z.record(z.string(), z.object({
    provider: z.enum(['anthropic', 'openai', 'none']),
    modelId: z.string(),
    purpose: z.string().optional(),
  })),
  apiKeys: z.record(z.string(), z.string()),
  review: z.object({
    blockOnFailure: z.boolean().default(true),
    severityThreshold: z.enum(['error', 'warning', 'info']).default('warning'),
    maxTokensPerReview: z.number().int().positive().default(8000),
  }),
  pr: z.object({
    draft: z.boolean().default(true),
    platform: z.enum(['github', 'gitlab']).default('github'),
    labels: z.array(z.string()).default([]),
  }),
});

export type BlueCodeConfig = z.infer<typeof blueCodeConfigSchema>;

// ─── 커스텀 에러 ──────────────────────────────────────────────────────────────

export class ConfigError extends Error {
  constructor(
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * .bluecode/config.json을 읽고, 환경변수를 치환하고, Zod 검증을 수행.
 *
 * @param cwd - 프로젝트 루트 경로
 * @returns 검증된 BlueCodeConfig
 * @throws ConfigError — 파일 없음, 파싱 실패, 검증 실패
 */
export function loadConfig(cwd: string): BlueCodeConfig;

/**
 * apiKeys 값에서 ${ENV_VAR} 패턴을 실제 환경변수 값으로 치환.
 *
 * 규칙:
 * 1. "${VAR_NAME}" → process.env[VAR_NAME] (존재하면 치환)
 * 2. "${VAR_NAME}" → 환경변수 없으면 원본 유지 (validateApiKeys에서 감지)
 * 3. 일반 문자열 → 그대로 유지 (직접 입력된 토큰)
 *
 * @example
 * resolveEnvVars({ anthropic: '${ANTHROPIC_API_KEY}' })
 * // ANTHROPIC_API_KEY=sk-xxx → { anthropic: 'sk-xxx' }
 */
export function resolveEnvVars(
  apiKeys: Record<string, string>,
): Record<string, string>;

/**
 * API 키가 유효한지 확인.
 *
 * 무효 조건:
 * - 빈 문자열
 * - 미치환 환경변수 패턴 (${...} 포함)
 * - 'your-api-key-here' 같은 플레이스홀더
 *
 * @returns 유효하지 않은 키 목록 (빈 배열이면 모두 유효)
 */
export function validateApiKeys(
  config: BlueCodeConfig,
): string[];
```

**구현 로직:**

```typescript
export function loadConfig(cwd: string): BlueCodeConfig {
  const configPath = join(cwd, '.bluecode', 'config.json');

  // 1. 파일 존재 확인
  if (!existsSync(configPath)) {
    throw new ConfigError(
      '.bluecode/config.json을 찾을 수 없습니다.',
      'bluecode init을 먼저 실행하세요.',
    );
  }

  // 2. 파일 읽기 + JSON 파싱
  let raw: unknown;
  try {
    const text = readFileSync(configPath, 'utf-8');
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(
      `config.json 파싱 실패: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 3. Zod 검증
  const result = blueCodeConfigSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map(i => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new ConfigError(
      `config.json 검증 실패:\n${issues}`,
      '스키마 문서를 참조하세요: https://bluecode.dev/schemas/config-v1.json',
    );
  }

  // 4. 환경변수 치환
  const config = result.data;
  config.apiKeys = resolveEnvVars(config.apiKeys);

  return config;
}

export function resolveEnvVars(
  apiKeys: Record<string, string>,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  const envPattern = /^\$\{(.+)\}$/;

  for (const [key, value] of Object.entries(apiKeys)) {
    const match = envPattern.exec(value);
    if (match) {
      const envName = match[1]!;
      resolved[key] = process.env[envName] ?? value;  // 환경변수 없으면 원본 유지
    } else {
      resolved[key] = value;
    }
  }

  return resolved;
}

export function validateApiKeys(config: BlueCodeConfig): string[] {
  const invalid: string[] = [];
  const placeholderPattern = /^\$\{.+\}$/;  // 미치환 패턴

  // 실제 사용되는 provider만 확인
  const usedProviders = new Set(
    Object.values(config.models)
      .filter(m => m.provider !== 'none')
      .map(m => m.provider)
  );

  for (const provider of usedProviders) {
    const key = config.apiKeys[provider];
    if (!key || key.trim().length === 0 || placeholderPattern.test(key)) {
      invalid.push(provider);
    }
  }

  return invalid;
}
```

**에러 케이스:**

| 상황                    | 에러 타입       | hint                                          |
|-------------------------|-----------------|------------------------------------------------|
| 파일 없음               | `ConfigError`   | `bluecode init을 먼저 실행하세요.`              |
| JSON 구문 에러          | `ConfigError`   | (JSON.parse 에러 메시지 전달)                  |
| Zod 검증 실패           | `ConfigError`   | 필드별 에러 목록 + 스키마 문서 링크            |
| 환경변수 미설정         | (검증 시 감지)  | `ANTHROPIC_API_KEY 환경변수를 설정하세요.`     |
| 파일 읽기 권한 없음     | `ConfigError`   | `config.json을 읽을 수 없습니다.`              |

---

### 2.3 `packages/cli/src/utils/display.ts`

> 터미널 출력 포맷 — chalk 기반 리뷰 결과 렌더링

**의존하는 기존 모듈:**

| 모듈                    | 사용                |
|-------------------------|---------------------|
| `chalk`                 | 색상, 굵기, 밑줄    |
| `../utils/logger`       | info, error 등 기본 출력 |

**인터페이스:**

```typescript
import type { WorkflowRun } from '@bluecode/core';
import type { TaskRunner } from '@bluecode/core';

/**
 * 리뷰 통과 시 성공 메시지 렌더링.
 *
 * 출력 예시:
 *   ✓ Review Passed
 *     5 files reviewed · 3 rules applied · 0 issues
 */
export function renderSuccess(reviewResult: ReviewResult | null): void;

/**
 * 리뷰 실패 시 피드백 목록 렌더링.
 *
 * - severityThreshold 이상의 피드백만 표시
 * - 피드백은 severity → filePath → line 순으로 정렬
 * - suggestion이 있으면 인덴트된 코드 블록으로 표시
 *
 * 출력 예시:
 *   ✖ Review Failed
 *
 *     src/utils/auth.ts:42
 *       error  [No Default Exports] default export 사용 금지
 *       ┊ export function authenticate() { ... }
 *
 *     src/api/handler.ts:15-18
 *       warning  [Error Handling] catch 블록에서 에러를 무시하고 있습니다
 *       ┊ logger.error('handler failed', { error }); throw error;
 *
 *     ──────────────────────────────
 *     2 errors · 1 warning | 5 files reviewed · 3 rules applied
 */
export function renderReviewFeedback(
  result: ReviewResult,
  severityThreshold: 'error' | 'warning' | 'info',
): void;

/**
 * 워크플로우 시스템 에러 렌더링 (에이전트 실패, 타임아웃 등).
 *
 * 출력 예시:
 *   ✖ Workflow Error
 *     Node 'code-reviewer' failed: API 인증 실패
 */
export function renderWorkflowError(run: WorkflowRun): void;

/**
 * 에이전트별 토큰 사용량 + 총 비용 렌더링.
 *
 * 출력 예시:
 *   ─── Token Usage ───
 *     diff-analyzer   4,200 in · 480 out  $0.0054
 *     rag-retriever       0 in ·   0 out  $0.0000
 *     code-reviewer   8,100 in · 950 out  $0.0389
 *     pr-writer       2,800 in · 520 out  $0.0161
 *     ──────────────────────────────────────
 *     Total          15,100 in · 1,950 out  $0.0604
 *     Duration: 12.3s
 */
export function renderTokenUsage(
  run: WorkflowRun,
  taskRunner: TaskRunner,
): void;

/**
 * 사전 검증 실패 메시지 렌더링.
 *
 * 출력 예시:
 *   ✖ 사전 검증 실패
 *     .bluecode/config.json을 찾을 수 없습니다.
 *     → bluecode init을 먼저 실행하세요.
 */
export function renderConfigError(err: ConfigError): void;
```

**핵심 구현 로직:**

```typescript
import chalk from 'chalk';

const SEVERITY_COLORS = {
  error: chalk.red,
  warning: chalk.yellow,
  info: chalk.blue,
  suggestion: chalk.gray,
} as const;

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2, suggestion: 3 } as const;

export function renderReviewFeedback(
  result: ReviewResult,
  severityThreshold: 'error' | 'warning' | 'info',
): void {
  console.log('');
  console.log(chalk.red.bold('✖ Review Failed'));
  console.log('');

  const thresholdOrder = SEVERITY_ORDER[severityThreshold];

  // 심각도 필터링 + 정렬 (severity → filePath → line)
  const filtered = result.feedbacks
    .filter(f => SEVERITY_ORDER[f.severity] <= thresholdOrder)
    .sort((a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
      || a.filePath.localeCompare(b.filePath)
      || (a.line ?? 0) - (b.line ?? 0)
    );

  for (const fb of filtered) {
    const location = fb.endLine
      ? `${fb.filePath}:${fb.line}-${fb.endLine}`
      : fb.line
        ? `${fb.filePath}:${fb.line}`
        : fb.filePath;

    const colorFn = SEVERITY_COLORS[fb.severity];

    console.log(`  ${chalk.underline(location)}`);
    console.log(`    ${colorFn(fb.severity)}  ${chalk.dim(`[${fb.rule}]`)} ${fb.message}`);

    if (fb.suggestion) {
      console.log(chalk.dim(`    ┊ ${fb.suggestion}`));
    }
    console.log('');
  }

  // 요약 라인
  const counts = countBySeverity(filtered);
  const summaryParts: string[] = [];
  if (counts.error > 0) summaryParts.push(chalk.red(`${counts.error} errors`));
  if (counts.warning > 0) summaryParts.push(chalk.yellow(`${counts.warning} warnings`));
  if (counts.info > 0) summaryParts.push(chalk.blue(`${counts.info} info`));

  console.log(chalk.dim('  ──────────────────────────────'));
  console.log(`  ${summaryParts.join(' · ')} | ${result.filesReviewed} files reviewed · ${result.rulesApplied} rules applied`);
  console.log('');

  if (counts.error > 0) {
    console.log(chalk.red('  리뷰를 통과하려면 error 수준 위반을 수정하세요.'));
  }
}

export function renderTokenUsage(
  run: WorkflowRun,
  taskRunner: TaskRunner,
): void {
  console.log('');
  console.log(chalk.dim('─── Token Usage ───'));

  let totalInput = 0;
  let totalOutput = 0;
  let totalCost = 0;

  for (const [nodeId, taskId] of Object.entries(run.taskIds)) {
    const task = taskRunner.get(taskId);
    if (!task?.tokenUsage) continue;

    const { input_tokens, output_tokens } = task.tokenUsage;
    const cost = estimateCost(task.agentId, input_tokens, output_tokens);

    totalInput += input_tokens;
    totalOutput += output_tokens;
    totalCost += cost;

    const name = task.agentId.padEnd(16);
    const inp = formatNumber(input_tokens).padStart(6);
    const out = formatNumber(output_tokens).padStart(6);
    console.log(chalk.dim(`  ${name} ${inp} in · ${out} out  ${formatCost(cost)}`));
  }

  console.log(chalk.dim('  ──────────────────────────────────────'));
  const name = 'Total'.padEnd(16);
  const inp = formatNumber(totalInput).padStart(6);
  const out = formatNumber(totalOutput).padStart(6);
  console.log(`  ${name} ${inp} in · ${out} out  ${chalk.bold(formatCost(totalCost))}`);

  if (run.completedAt && run.startedAt) {
    const durationSec = ((run.completedAt - run.startedAt) / 1000).toFixed(1);
    console.log(chalk.dim(`  Duration: ${durationSec}s`));
  }
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function formatCost(usd: number): string {
  return usd < 0.5 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}
```

**출력 예시 모음:**

**통과 시:**

```
  ✓ Review Passed
    5 files reviewed · 3 rules applied · 0 issues

─── Token Usage ───
  diff-analyzer     4,200 in ·   480 out  $0.0054
  rag-retriever         0 in ·     0 out  $0.0000
  code-reviewer     8,100 in ·   950 out  $0.0389
  ──────────────────────────────────────
  Total            12,300 in · 1,430 out  $0.0443
  Duration: 8.2s
```

**실패 시:**

```
  ✖ Review Failed

  src/utils/auth.ts:42
    error  [No Default Exports] default export 사용 금지 — named export로 변경하세요
    ┊ export function authenticate() { ... }

  src/api/handler.ts:15-18
    warning  [Error Handling] catch 블록에서 에러를 무시하고 있습니다
    ┊ logger.error('handler failed', { error }); throw error;

  ──────────────────────────────
  1 error · 1 warning | 5 files reviewed · 3 rules applied

  리뷰를 통과하려면 error 수준 위반을 수정하세요.

─── Token Usage ───
  diff-analyzer     4,200 in ·   480 out  $0.0054
  rag-retriever         0 in ·     0 out  $0.0000
  code-reviewer     8,100 in ·   950 out  $0.0389
  ──────────────────────────────────────
  Total            12,300 in · 1,430 out  $0.0443
  Duration: 8.2s
```

**시스템 에러 시:**

```
  ✖ Workflow Error
    Node 'code-reviewer' failed: API 인증 실패

    → ANTHROPIC_API_KEY 환경변수를 확인하세요.

─── Token Usage ───
  diff-analyzer     4,200 in · 480 out  $0.0054
  ──────────────────────────────────────
  Total             4,200 in · 480 out  $0.0054
  Duration: 3.1s
```

---

### 2.4 `packages/core/src/index.ts`

> core 패키지의 public API export 정리

**현재 상태:**

```typescript
export * from './swarm/index.js';
export * from './agents/index.js';
export * from './rag/index.js';
export * from './models/index.js';
export * from './git/index.js';
```

**필요한 변경:**

```typescript
// ─── Swarm (Coordinator, Mailbox, TaskRunner) ─────────────────────────────────
export * from './swarm/index.js';

// ─── Agents (AgentDefinition, AgentHandler, built-in agent instances) ─────────
export * from './agents/index.js';

// ─── RAG (Chunker, Indexer, Retriever) ────────────────────────────────────────
export * from './rag/index.js';

// ─── Models (ModelConfig, TokenUsage, adapter, tokenTracker) ──────────────────
export * from './models/index.js';

// ─── Git (diff, pr) ──────────────────────────────────────────────────────────
export * from './git/index.js';

// ─── Workflows ────────────────────────────────────────────────────────────────
export * from './workflows/reviewFlow.js';
```

**누락된 export:** `workflows/reviewFlow.js`가 빠져 있다. 이것을 추가해야 CLI에서 `@bluecode/core`로 import 가능하다.

---

### 2.5 `packages/cli/src/index.ts`

> CLI 진입점에 push 명령어 등록

**현재 상태:**

```typescript
import { Command } from 'commander';
import { runInit } from './commands/init.js';

const program = new Command();
program.name('bluecode').description('AI-powered code review CLI').version('0.1.0');

program
  .command('init')
  .description('...')
  .option('-f, --force', '...')
  .action(async (options) => { await runInit(options, process.cwd()); });

program.parse();
```

**추가할 명령어 등록:**

```typescript
import { runPush } from './commands/push.js';

program
  .command('push')
  .description('스테이징된 변경을 AI 코드 리뷰 후 push')
  .option('--pr', 'Draft PR 자동 생성 (기본 off)')
  .option('-v, --verbose', '상세 출력 모드')
  .action(async (options: { pr?: boolean; verbose?: boolean }) => {
    await runPush(options);
  });
```

---

## 3. 데이터 흐름 상세

각 단계에서 어떤 데이터가 어떤 형태로 흐르는지 정리한다.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│  단계                      │  데이터 타입        │  크기 추정              │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  git diff --cached         │  string             │  ~2,000–50,000자        │
│       │                                                                     │
│       ▼                                                                     │
│  initialResults에 주입     │  { 'git-diff': string }                        │
│       │                                                                     │
│       ▼                                                                     │
│  diff-analyzer             │                                                │
│    input:  string (raw diff)                                                │
│    output: DiffSummary     │  ~500–2,000자 (JSON) │  ~500 출력 토큰        │
│       │                                                                     │
│       ▼                                                                     │
│  rag-retriever             │                                                │
│    input:  DiffSummary     │  (resolveInput: string source → 값 전달)       │
│    output: string          │  ~1,000–5,000자     │  0 토큰 (fuse.js)       │
│       │                    │  "[Team Convention Context]...[End...]"         │
│       ▼                                                                     │
│  code-reviewer             │                                                │
│    input:  { 'diff-summary': DiffSummary, 'relevant-rules': string }       │
│    output: ReviewResult    │  ~500–3,000자 (JSON) │  ~1,000 출력 토큰       │
│       │                                                                     │
│       ▼ (조건: review-result.approved === true)                             │
│  pr-writer                 │                                                │
│    input:  { 'diff-summary': DiffSummary, 'review-result': ReviewResult }  │
│    output: PrContent       │  ~300–1,500자 (JSON) │  ~500 출력 토큰         │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Coordinator 확장 설계

### 4.1 `initialResults` 파라미터

`git-diff`처럼 워크플로우 외부에서 주입되는 데이터를 `WorkflowRun.results`에 미리 넣는 패턴.

**변경 파일:** `packages/core/src/swarm/coordinator.ts`

```typescript
// 추가할 타입
export interface CoordinatorRunOptions {
  /** 워크플로우 시작 전 results에 주입할 외부 데이터 */
  initialResults?: Record<string, unknown>;
}

// 변경할 시그니처
async run(
  config: WorkflowConfig,
  options?: CoordinatorRunOptions,
): Promise<WorkflowRun>

// 변경할 코드 (L189-196)
const workflowRun: WorkflowRun = {
  id: nanoid(),
  config,
  status: 'running',
  results: { ...options?.initialResults },  // 변경: {} → spread
  taskIds: {},
  skippedNodes: [],
  startedAt: Date.now(),
};
```

**영향 분석:**
- 기존 테스트: `options` 미전달 시 `undefined?.initialResults` → `undefined` → `{ ...undefined }` → `{}` → 동일 동작
- 기존 `resolveInput`: `source: 'git-diff'`가 `results`에 존재하면 값을 직접 반환 → 정상 동작

### 4.2 `resolveInput` 동작 확인

현재 구현에서 `initialResults`에 `'git-diff': rawDiff` 가 주입되면:

```
노드: diff-analyzer (source: 'git-diff')
  → resolveInput 호출
  → typeof source === 'string' → source in results? → YES ('git-diff' ∈ results)
  → typeof value === 'string' → YES → `"${value}"` 반환
```

문제: raw diff가 `"..."` 로 래핑된다. 이는 `resolveInput`의 현재 로직(`typeof value === 'string' ? \`"${value}"\` : value`)이 string 값을 따옴표로 감싸기 때문이다.

**해결 방안:** `resolveInput`을 수정하여 외부 입력(initialResults)도 raw 값 그대로 전달하거나, diff-analyzer의 `execute()`에서 따옴표를 strip하는 처리를 추가한다.

권장: `resolveInput`에서 string wrapping을 제거하고 raw 값을 전달. 이 변경은 phase4-agentic-review.md에서 설계한 에이전트 구현과 맞물린다.

---

## 5. 사전 검증 (`validatePrerequisites`)

```typescript
/**
 * push 실행 전 필수 조건 확인.
 *
 * 확인 항목:
 * 1. cwd가 Git 저장소인지 (.git/ 존재)
 * 2. .bluecode/ 폴더가 초기화되었는지
 * 3. API 키가 유효한지 (LLM 에이전트가 있는 경우)
 *
 * @throws ConfigError — 조건 미충족 시
 */
function validatePrerequisites(
  cwd: string,
  config: BlueCodeConfig,
): void {
  // 1. Git 저장소 확인
  if (!isGitRepo(cwd)) {
    throw new ConfigError(
      'Git 저장소가 아닙니다.',
      'git init 후 다시 시도하세요.',
    );
  }

  // 2. .bluecode/ 확인
  if (!existsSync(join(cwd, '.bluecode'))) {
    throw new ConfigError(
      '.bluecode/ 폴더가 없습니다.',
      'bluecode init을 먼저 실행하세요.',
    );
  }

  // 3. API 키 확인
  const invalidKeys = validateApiKeys(config);
  if (invalidKeys.length > 0) {
    const providers = invalidKeys.join(', ');
    throw new ConfigError(
      `다음 프로바이더의 API 키가 설정되지 않았습니다: ${providers}`,
      '환경변수를 설정하거나 config.json의 apiKeys를 확인하세요.',
    );
  }
}
```

---

## 6. CLI 전체 파일 구조 (변경 후)

```
packages/cli/src/
├── index.ts                     ← push 명령어 등록 추가
├── commands/
│   ├── init.ts                  (기존 — 변경 없음)
│   └── push.ts                  ★ 신규
├── utils/
│   ├── config.ts                ★ 신규
│   ├── display.ts               ★ 신규
│   ├── logger.ts                (기존 — 변경 없음)
│   ├── fs.ts                    (기존 — 변경 없음)
│   └── prompt.ts                (기존 — 변경 없음)
├── templates/
│   ├── config.ts                (기존 — 변경 없음)
│   ├── review-flow.ts           (기존 — 변경 없음)
│   └── ...                      (기존 — 변경 없음)
└── __tests__/
    ├── init.test.ts             (기존 — 변경 없음)
    ├── push.test.ts             ★ 신규
    ├── config.test.ts           ★ 신규
    └── display.test.ts          ★ 신규
```

---

## 7. 구현 순서 (의존 관계 기준)

```
1. packages/core/src/index.ts
   └→ workflows/reviewFlow.js export 추가 (1줄)

2. packages/core/src/swarm/coordinator.ts
   └→ CoordinatorRunOptions + initialResults 확장 (5줄)

3. packages/cli/src/utils/config.ts ★
   └→ loadConfig, resolveEnvVars, validateApiKeys

4. packages/cli/src/utils/display.ts ★
   └→ renderSuccess, renderReviewFeedback, renderWorkflowError, renderTokenUsage

5. packages/cli/src/commands/push.ts ★
   └→ runPush (전체 오케스트레이션)

6. packages/cli/src/index.ts
   └→ push 명령어 등록 (5줄)
```

단계 1-2는 core 패키지의 기존 코드 소규모 수정이다.
단계 3-5는 CLI 패키지의 신규 파일 생성이다.
단계 6은 CLI 진입점에 명령어를 등록하는 최종 단계다.

---

## 8. 테스트 계획

### 단위 테스트

| 파일                   | 테스트 항목                                                             |
|------------------------|-------------------------------------------------------------------------|
| `config.test.ts`       | loadConfig: 정상 로드, 파일 없음, JSON 에러, Zod 에러                    |
|                        | resolveEnvVars: 환경변수 치환, 미설정 시 원본 유지, 직접 입력 값        |
|                        | validateApiKeys: LLM 에이전트 있는 키만 검증, none provider 스킵        |
| `display.test.ts`      | renderReviewFeedback: 심각도 필터링, 정렬 순서, suggestion 표시         |
|                        | renderTokenUsage: 숫자 포맷팅, 비용 계산, 빈 task 처리                  |
|                        | renderSuccess: approved + 통계, null 결과 처리                          |

### 통합 테스트

| 파일                   | 테스트 항목                                                             |
|------------------------|-------------------------------------------------------------------------|
| `push.test.ts`         | 전체 흐름 (mock된 에이전트): 통과 시나리오                              |
|                        | 전체 흐름: 리뷰 실패 시나리오 → exit 1                                  |
|                        | 빈 diff → 조기 종료, exit 0                                             |
|                        | config.json 없음 → ConfigError                                         |
|                        | API 키 미설정 → ConfigError                                             |
|                        | --pr 플래그 동작 (PR 생성 mock)                                         |
|                        | 워크플로우 타임아웃                                                     |

### 테스트 전략

```typescript
// push.test.ts — 에이전트를 mock하여 LLM 호출 없이 통합 테스트
vi.mock('@bluecode/core', async () => {
  const actual = await vi.importActual<typeof import('@bluecode/core')>('@bluecode/core');
  return {
    ...actual,
    getStagedDiff: vi.fn().mockResolvedValue('diff --git a/foo.ts ...'),
    buildIndex: vi.fn().mockResolvedValue({ documents: [], chunks: [], createdAt: '...' }),
  };
});

// config.test.ts — 임시 디렉토리에 config.json을 생성하여 테스트
function setupTempConfig(overrides?: Partial<BlueCodeConfig>): string {
  const tmpDir = mkdtempSync(join(tmpdir(), 'bluecode-'));
  const config = { ...defaultConfig, ...overrides };
  mkdirSync(join(tmpDir, '.bluecode'), { recursive: true });
  writeFileSync(join(tmpDir, '.bluecode', 'config.json'), JSON.stringify(config));
  return tmpDir;
}
```

---

## 9. 기존 코드 변경 요약

| 파일                                        | 변경 유형 | 변경 내용                                     | 영향도 |
|---------------------------------------------|-----------|------------------------------------------------|--------|
| `packages/core/src/index.ts`                | 수정      | `export * from './workflows/reviewFlow.js'` 추가 | 낮음 |
| `packages/core/src/swarm/coordinator.ts`    | 수정      | `CoordinatorRunOptions` 타입 + `run()` 시그니처 확장 | 낮음 |
| `packages/cli/src/index.ts`                 | 수정      | push 명령어 등록 (import + `.command()` 체인)  | 낮음 |

| 파일                                        | 변경 유형 | 설명                                           |
|---------------------------------------------|-----------|------------------------------------------------|
| `packages/cli/src/commands/push.ts`         | 신규      | push 명령어 핸들러                              |
| `packages/cli/src/utils/config.ts`          | 신규      | config.json 로더                                |
| `packages/cli/src/utils/display.ts`         | 신규      | 터미널 출력 포맷                                |
