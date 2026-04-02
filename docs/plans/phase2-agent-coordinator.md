# Plan: AgentRunner + Coordinator + Model Adapter

**Status**: 🟡 In Progress
**Created**: 2026-04-02
**Updated**: 2026-04-02
**Phase**: 2 — Swarm Engine
**선행 의존**: phase2-core-types.md (완료), phase2-mailbox-taskrunner.md (완료)

## Goal

Swarm 엔진의 상위 3개 모듈을 설계한다:
- **AgentRunner**: AgentDefinition + 입력을 받아 AI API를 호출하고 AgentResult를 반환하는 모델 호출 레이어
- **Coordinator**: WorkflowConfig JSON을 위상 정렬로 레이어 분리하여 병렬/순차 실행을 오케스트레이션
- **Model Adapter**: Vercel AI SDK 래퍼 — config.json 모델 설정 기반 프로바이더 초기화 + generateText + 토큰 사용량 반환

## Requirements

- AgentRunner는 AgentDefinition의 systemPrompt + 입력을 조합하여 Vercel AI SDK `generateText` 호출
- 에러 시 최대 2회 재시도 (exponential backoff, 05-model-adapter.md 패턴)
- Coordinator는 WorkflowConfig.nodes의 dependsOn을 위상 정렬하여 레이어 분리
- 같은 레이어의 에이전트는 `Promise.all`로 병렬 실행
- 조건부 실행 (WorkflowCondition) 평가 후 스킵 가능
- 전체 워크플로우 상태 관리 (idle → running → completed/failed)
- state.json 스냅샷 저장 (UI 대시보드용)

## Architecture Impact

- **Layers affected**: Core (packages/core/src/swarm/, packages/core/src/models/)
- **파일 변경**: agent-runner.ts (신규 생성), coordinator.ts (확장), adapter.ts (확장)
- **의존 관계**: Coordinator → TaskRunner → AgentRunner → Model Adapter

---

## 1. packages/core/src/models/adapter.ts — Model Adapter

### 1.1 분석 근거

- **05-model-adapter.md §1**: `getAnthropicClient()` 팩토리 패턴 — 환경변수로 프로바이더 분기
- **05-model-adapter.md §4**: `withRetry()` — 500ms base, 25% jitter, 최대 32s exponential backoff
- **05-model-adapter.md §7-3**: `shouldRetry()` — 408/429/529/5xx만 재시도
- **PRD §1.7**: Vercel AI SDK 사용 (`ai`, `@ai-sdk/anthropic`, `@ai-sdk/openai`)
- **현재 adapter.ts**: Vercel AI SDK의 `generateText`/`streamText`를 이미 사용 중이나 토큰 사용량 반환과 재시도가 없음

### 1.2 현재 상태 vs 목표

| 기능 | 현재 | 목표 |
|------|------|------|
| generateText 호출 | ✅ | 유지 |
| streamText 호출 | ✅ | 유지 |
| **토큰 사용량 반환** | ❌ (text만 반환) | TokenUsage 포함한 결과 객체 반환 |
| **재시도** | ❌ | withRetry 래퍼 추가 (exponential backoff) |
| **provider: none 처리** | ❌ (throw) | 명시적 에러 메시지 |
| **AbortSignal 전달** | ❌ | generateText에 abortSignal 전달 |

### 1.3 함수 시그니처

```typescript
import { generateText, streamText } from 'ai';
import { anthropic } from '@ai-sdk/anthropic';
import { openai } from '@ai-sdk/openai';
import type { ModelConfig, TokenUsage } from './types.js';

export interface GenerateResult {
  text: string;
  tokenUsage: TokenUsage;
}

export interface GenerateOptions {
  signal?: AbortSignal;
  /** 시스템 프롬프트 (에이전트별로 다름) */
  system?: string;
}

/** 재시도 포함 텍스트 생성 — 토큰 사용량을 함께 반환 */
export async function generate(
  config: ModelConfig,
  prompt: string,
  options?: GenerateOptions,
): Promise<GenerateResult>;

/** 스트리밍 텍스트 생성 (향후 UI 실시간 표시용) */
export function stream(
  config: ModelConfig,
  prompt: string,
  options?: GenerateOptions,
): ReturnType<typeof streamText>;
```

### 1.4 generate 핵심 로직

```
generate(config, prompt, options):
  if config.provider === 'none':
    throw new Error('Cannot generate text with provider "none"')

  provider = getProvider(config)
  maxRetries = config.maxRetries ?? 2

  for attempt = 1 to maxRetries + 1:
    try:
      result = await generateText({
        model: provider,
        prompt,
        system: options?.system,
        maxTokens: config.maxTokens,
        temperature: config.temperature,
        abortSignal: options?.signal,
      })

      return {
        text: result.text,
        tokenUsage: {
          input_tokens: result.usage.promptTokens,
          output_tokens: result.usage.completionTokens,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      }

    catch (err):
      if attempt > maxRetries || !shouldRetry(err):
        throw err
      delay = getRetryDelay(attempt)
      await sleep(delay)

getRetryDelay(attempt):
  // 05-model-adapter.md §4: 500ms base, 2^(attempt-1), 25% jitter, max 32s
  base = min(500 * 2^(attempt - 1), 32000)
  jitter = random() * 0.25 * base
  return base + jitter

shouldRetry(err):
  // 05-model-adapter.md §4: 네트워크 에러 + 특정 HTTP 상태만
  if err is TypeError (fetch 실패): return true
  if err has status: return [408, 429, 529].includes(status) || status >= 500
  return false
```

### 1.5 에러 케이스

| 케이스 | 처리 | 근거 |
|--------|------|------|
| provider: 'none' | throw 즉시 (재시도 안 함) | fuse.js 같은 비-LLM 도구 |
| 429 (rate limit) | 재시도 + exponential backoff | 05-model-adapter §4 |
| 529 (overloaded) | 재시도 | 05-model-adapter §4 |
| 5xx (서버 에러) | 재시도 | 05-model-adapter §4 |
| 400 (bad request) | 재시도 안 함 — 즉시 throw | 프롬프트 문제이므로 재시도 무의미 |
| 401/403 (auth) | 재시도 안 함 — 즉시 throw | API 키 문제 |
| AbortSignal.aborted | 즉시 throw (재시도 안 함) | 외부에서 명시적 취소 |
| 네트워크 타임아웃 | 재시도 | 05-model-adapter §4 |

---

## 2. packages/core/src/swarm/agent-runner.ts — AgentRunner

### 2.1 분석 근거

- **01-coordinator.md §3**: `runAgent()` — AgentDefinition + promptMessages → 독립 LLM 루프 실행
- **01-coordinator.md §3 "에이전트에게 넘기는 컨텍스트"**: systemPrompt + 환경 정보 + 초기 프롬프트를 조합하여 자급자족 프롬프트 생성
- **agents/types.ts**: `AgentHandler` 인터페이스 — `definition` + `execute(input, context)`
- **models/types.ts**: `ModelConfig` — 에이전트별 모델 설정 (config.json의 models 섹션)

### 2.2 역할 정의

AgentRunner는 **AgentHandler 인터페이스의 범용 구현체**다. `AgentDefinition`(순수 데이터)을 받아서:
1. config.json에서 `modelConfigKey`에 해당하는 `ModelConfig`를 조회
2. `systemPrompt` + `input`을 조합하여 프롬프트 구성
3. Model Adapter의 `generate()`를 호출
4. AI 응답을 `AgentResult`로 변환하여 반환

현재의 에이전트 스텁들(diff-analyzer, code-reviewer 등)은 `AgentHandler`를 직접 구현하는 하드코딩된 stub이다. AgentRunner는 이들을 대체하여 `AgentDefinition` 데이터만으로 에이전트를 동적으로 실행할 수 있게 한다.

### 2.3 함수 시그니처

```typescript
import type { AgentDefinition, AgentResult, AgentHandler, AgentContext } from '../agents/types.js';
import type { ModelConfig } from '../models/types.js';

export interface AgentRunnerDeps {
  /** config.json models 섹션에서 키로 ModelConfig를 조회 */
  resolveModelConfig: (key: string) => ModelConfig;
}

/** AgentDefinition → AgentHandler 변환 — 범용 AI 호출 핸들러 생성 */
export function createAgentHandler(
  definition: AgentDefinition,
  deps: AgentRunnerDeps,
): AgentHandler;
```

### 2.4 createAgentHandler 핵심 로직

```
createAgentHandler(definition, deps):
  return {
    definition,

    async execute(input, context?):
      startedAt = Date.now()
      modelConfig = deps.resolveModelConfig(definition.modelConfigKey)

      // 1. 프롬프트 조합 (01-coordinator.md §3: 자급자족 프롬프트 원칙)
      prompt = buildPrompt(definition, input, context?.previousResults)

      // 2. AI API 호출 (Model Adapter 경유)
      try:
        result = await generate(modelConfig, prompt, {
          system: definition.systemPrompt,
          signal: context?.signal,
        })
      catch (err):
        return {
          status: 'failed',
          output: null,
          error: err.message,
          tokenUsage: ZERO_USAGE,
          durationMs: Date.now() - startedAt,
        }

      // 3. 결과 변환
      return {
        status: 'completed',
        output: result.text,
        tokenUsage: result.tokenUsage,
        durationMs: Date.now() - startedAt,
      }
  }

buildPrompt(definition, input, previousResults):
  parts = []

  // 이전 에이전트 결과 주입 (Synthesis 원칙: 구체적 스펙으로 전달)
  if previousResults:
    for [key, value] of Object.entries(previousResults):
      parts.push(`[${key}의 결과]\n${JSON.stringify(value)}`)

  // 현재 에이전트 입력
  parts.push(typeof input === 'string' ? input : JSON.stringify(input))

  return parts.join('\n\n---\n\n')
```

### 2.5 의존성 주입 설계 (deps 패턴)

```
근거: 05-model-adapter.md §6 — QueryDeps 패턴
```

`AgentRunnerDeps`로 `resolveModelConfig`를 주입하는 이유:
1. **테스트 용이성**: fake ModelConfig를 주입하여 API 호출 없이 테스트
2. **config.json 위치 비종속**: AgentRunner는 config.json 파싱을 모름 — Coordinator가 파싱 후 주입
3. **모듈 경계 명확화**: AgentRunner는 models/ 레이어의 세부사항을 몰라도 됨

```typescript
// 프로덕션에서 Coordinator가 주입하는 deps
const deps: AgentRunnerDeps = {
  resolveModelConfig: (key) => {
    const config = parsedConfigJson.models[key];
    if (!config) throw new Error(`Model config not found: ${key}`);
    return modelConfigSchema.parse(config);
  },
};
```

### 2.6 에러 케이스

| 케이스 | 처리 | 반환 |
|--------|------|------|
| modelConfigKey가 config.json에 없음 | resolveModelConfig가 throw → catch → AgentResult.failed | `{ status: 'failed', error: 'Model config not found: ...' }` |
| provider: 'none' (fuse.js 등) | generate()가 throw → catch | `{ status: 'failed', error: 'Cannot generate...' }` |
| API 호출 실패 (재시도 소진 후) | generate()가 throw → catch | `{ status: 'failed', error: '...' }` |
| AbortSignal aborted | generate()가 throw → catch | `{ status: 'failed', error: 'AbortError' }` |
| 정상 완료 | — | `{ status: 'completed', output: text, tokenUsage }` |

---

## 3. packages/core/src/swarm/coordinator.ts — Coordinator

### 3.1 분석 근거

- **01-coordinator.md §1**: 4단계 워크플로 (Research → Synthesis → Implementation → Verification)
- **01-coordinator.md §1 "병렬 vs 직렬 판단"**: 의존성 없는 에이전트끼리 병렬, 의존성 있으면 순차
- **01-coordinator.md §5 "Synthesis 원칙"**: 에이전트 결과를 그대로 패스스루하지 않음 — 현재는 output 키로 참조 (LLM 기반 synthesis는 Phase 4에서)
- **swarm/types.ts**: `WorkflowConfig`, `WorkflowNode`, `WorkflowCondition`
- **PRD §1.4 시나리오 2**: `bluecode push` → Diff Analyzer → RAG Retriever → Code Reviewer → PR Writer

### 3.2 현재 상태 vs 목표

```typescript
// 현재 coordinator.ts — 단순 컨테이너
export class Coordinator {
  readonly mailbox: Mailbox;
  readonly taskRunner: TaskRunner;
  constructor() { ... }
}
```

목표: WorkflowConfig를 입력받아 위상 정렬 → 레이어별 병렬 실행 → 결과 수집 → 상태 스냅샷

### 3.3 워크플로우 상태 타입

```typescript
export type WorkflowStatus = 'idle' | 'running' | 'completed' | 'failed';

export interface WorkflowRun {
  id: string;
  config: WorkflowConfig;
  status: WorkflowStatus;
  /** 노드별 실행 결과 — output 키로 인덱싱 */
  results: Record<string, unknown>;
  /** 노드별 Task ID */
  taskIds: Record<string, string>;
  /** 스킵된 노드 ID (조건 미충족) */
  skippedNodes: string[];
  startedAt: number;
  completedAt?: number;
  error?: string;
}

export interface WorkflowSnapshot {
  run: WorkflowRun;
  tasks: Record<string, Task>;
  timestamp: number;
}
```

### 3.4 클래스 시그니처

```typescript
import { Mailbox } from './mailbox.js';
import { TaskRunner } from './task-runner.js';
import type { WorkflowConfig, WorkflowNode, Task } from './types.js';
import type { AgentHandler } from '../agents/types.js';

export interface CoordinatorDeps {
  /** agentId → AgentHandler 매핑 (에이전트 레지스트리) */
  resolveHandler: (agentId: string) => AgentHandler;
  /** 스냅샷 저장 (UI 대시보드용) — 선택적 */
  saveSnapshot?: (snapshot: WorkflowSnapshot) => Promise<void>;
}

export class Coordinator {
  readonly mailbox: Mailbox;
  readonly taskRunner: TaskRunner;

  constructor(deps?: CoordinatorDeps);

  /** 워크플로우 실행 — 위상 정렬 → 레이어별 병렬 실행 */
  run(config: WorkflowConfig): Promise<WorkflowRun>;

  /** 현재 워크플로우 상태 조회 */
  getStatus(): WorkflowRun | undefined;

  /** 전체 워크플로우 취소 — 진행 중인 모든 Task를 kill */
  cancel(): void;
}
```

### 3.5 위상 정렬 알고리즘 (Kahn's Algorithm)

```
topologicalSort(nodes: WorkflowNode[]): WorkflowNode[][]

  // 1. 인접 리스트 + 진입 차수 계산
  adjacency = Map<nodeId, Set<nodeId>>()     // nodeId → 이 노드에 의존하는 노드들
  inDegree = Map<nodeId, number>()

  for node in nodes:
    inDegree.set(node.id, node.dependsOn.length)
    for dep in node.dependsOn:
      adjacency.get(dep).add(node.id)

  // 2. 진입 차수 0인 노드로 시작 큐 구성
  queue = nodes.filter(n => inDegree.get(n.id) === 0)
  layers = []

  // 3. BFS — 같은 "라운드"에 처리된 노드가 하나의 레이어
  while queue is not empty:
    currentLayer = [...queue]
    layers.push(currentLayer)
    nextQueue = []

    for node in currentLayer:
      for dependentId in adjacency.get(node.id):
        inDegree.set(dependentId, inDegree.get(dependentId) - 1)
        if inDegree.get(dependentId) === 0:
          nextQueue.push(nodes.find(n => n.id === dependentId))

    queue = nextQueue

  // 4. 순환 의존성 검증
  processedCount = layers.flat().length
  if processedCount !== nodes.length:
    throw new Error('Circular dependency detected in workflow')

  return layers
```

**review-flow.json 예시 적용:**

```
nodes:
  diff-analyze (dependsOn: [])
  rag-retrieve (dependsOn: [diff-analyze])
  code-review  (dependsOn: [diff-analyze, rag-retrieve])
  pr-write     (dependsOn: [code-review], condition: review-result.passed === true)

위상 정렬 결과:
  Layer 0: [diff-analyze]           ← 의존성 없음, 단독 실행
  Layer 1: [rag-retrieve]           ← diff-analyze에만 의존
  Layer 2: [code-review]            ← diff-analyze + rag-retrieve 모두 완료 대기
  Layer 3: [pr-write]               ← code-review 완료 + 조건부 실행
```

### 3.6 run() 핵심 로직

```
run(config):
  // 1. 초기화
  workflowRun = {
    id: nanoid(),
    config,
    status: 'running',
    results: {},
    taskIds: {},
    skippedNodes: [],
    startedAt: Date.now(),
  }

  // 2. 위상 정렬
  layers = topologicalSort(config.nodes)

  // 3. 워크플로우 타임아웃 설정
  workflowTimer = setTimeout(() => this.cancel(), config.timeout * 1000)

  try:
    // 4. 레이어 순서대로 실행
    for layer in layers:
      // 조건부 실행 평가 — 조건 미충족 노드는 스킵
      executableNodes = layer.filter(node => evaluateCondition(node, workflowRun.results))
      skippedNodes = layer.filter(node => !executableNodes.includes(node))
      workflowRun.skippedNodes.push(...skippedNodes.map(n => n.id))

      if executableNodes.length === 0:
        continue

      // 같은 레이어 = 의존성 없음 = 병렬 실행
      tasks = await Promise.all(
        executableNodes.map(node => {
          handler = this.deps.resolveHandler(node.agent)
          input = resolveInput(node, workflowRun.results)

          return this.taskRunner.runAgent(handler, input, {
            workflowRunId: workflowRun.id,
            notifyTo: 'coordinator',
            timeoutMs: config.timeout * 1000,  // 개별 노드 타임아웃 = 워크플로우 타임아웃
          })
        })
      )

      // 결과 수집 — output 키로 인덱싱
      for (i, node) in executableNodes:
        task = tasks[i]
        workflowRun.taskIds[node.id] = task.id
        if task.status === 'completed':
          workflowRun.results[node.output] = task.output
        else:
          // onFailure 정책 평가
          if config.onFailure.action === 'block':
            throw new WorkflowNodeError(node.id, task.error)
          if config.onFailure.action === 'warn':
            // 로깅 후 계속 — results에 null 기록
            workflowRun.results[node.output] = null

      // 스냅샷 저장
      await this.saveSnapshot(workflowRun)

    // 5. 완료
    workflowRun.status = 'completed'
    workflowRun.completedAt = Date.now()

  catch (err):
    workflowRun.status = 'failed'
    workflowRun.error = err.message
    workflowRun.completedAt = Date.now()

  finally:
    clearTimeout(workflowTimer)
    await this.saveSnapshot(workflowRun)

  return workflowRun
```

### 3.7 조건부 실행 평가

```
evaluateCondition(node, results):
  if !node.condition: return true  // 조건 없으면 항상 실행

  // dot-path로 결과 접근: "review-result.passed" → results["review-result"]["passed"]
  value = resolveDotPath(results, node.condition.field)
  return value === node.condition.equals

resolveDotPath(obj, path):
  parts = path.split('.')
  current = obj
  for part in parts:
    if current is null or undefined: return undefined
    current = current[part]
  return current
```

### 3.8 입력 해석

```
resolveInput(node, results):
  source = node.input.source

  if typeof source === 'string':
    // 단일 소스 — results에서 조회 또는 외부 소스 키
    return results[source] ?? source  // results에 없으면 소스 이름 자체를 반환 (git-diff 같은 외부 소스)

  if Array.isArray(source):
    // 복수 소스 — 키-값 객체로 조합
    merged = {}
    for key in source:
      merged[key] = results[key] ?? null
    return merged
```

### 3.9 cancel() 로직

```
cancel():
  if workflowRun.status !== 'running': return

  // 진행 중인 모든 Task를 kill
  for [nodeId, taskId] of workflowRun.taskIds:
    task = this.taskRunner.get(taskId)
    if task && !isTerminalTaskStatus(task.status):
      try:
        this.taskRunner.kill(taskId)
      catch: // 이미 터미널이면 무시

  workflowRun.status = 'failed'
  workflowRun.error = 'Workflow cancelled'
  workflowRun.completedAt = Date.now()
```

### 3.10 state.json 스냅샷

```
saveSnapshot(run):
  if !this.deps.saveSnapshot: return

  snapshot: WorkflowSnapshot = {
    run,
    tasks: Object.fromEntries(
      Object.values(run.taskIds)
        .map(id => [id, this.taskRunner.get(id)])
        .filter(([_, t]) => t !== undefined)
    ),
    timestamp: Date.now(),
  }
  await this.deps.saveSnapshot(snapshot)
```

**저장 위치**: `.bluecode/state.json` — `bluecode ui` 대시보드가 이 파일을 폴링하여 워크플로우 진행 상태를 시각화한다.

### 3.11 에러 케이스

| 케이스 | 처리 | 근거 |
|--------|------|------|
| 순환 의존성 | `topologicalSort()`에서 throw | — |
| agentId에 해당하는 handler 없음 | `resolveHandler()`가 throw → 워크플로우 failed | — |
| 노드 실패 + onFailure: 'block' | 즉시 throw → 워크플로우 failed | PRD review-flow.json |
| 노드 실패 + onFailure: 'warn' | 로깅 후 계속, results[output] = null | — |
| 노드 실패 + onFailure: 'continue' | 무시하고 계속 | — |
| 워크플로우 타임아웃 | cancel() 호출 → 모든 running task kill | WorkflowConfig.timeout |
| 조건 미충족 노드 | skippedNodes에 기록, 실행하지 않음 | WorkflowCondition |
| saveSnapshot 실패 | 로깅만, 워크플로우 실행에 영향 없음 | 사이드이펙트 격리 |

---

## 4. 전체 데이터 흐름 다이어그램

```
사용자: bluecode push
    │
    ▼
CLI: packages/cli/src/commands/push.ts
    │
    ├─ 1. git diff 수집 (외부 입력)
    │
    ├─ 2. .bluecode/workflows/review-flow.json 파싱 → WorkflowConfig
    │
    ├─ 3. .bluecode/config.json 파싱 → models 섹션
    │
    ├─ 4. AgentRunner deps 구성:
    │      resolveModelConfig = (key) => config.models[key]
    │
    ├─ 5. 에이전트 핸들러 레지스트리 구성:
    │      handlers = {
    │        'diff-analyzer': createAgentHandler(diffDef, deps),
    │        'rag-retriever': createAgentHandler(ragDef, deps),
    │        'code-reviewer': createAgentHandler(reviewDef, deps),
    │        'pr-writer':     createAgentHandler(prDef, deps),
    │      }
    │
    ├─ 6. Coordinator 생성:
    │      coordinator = new Coordinator({
    │        resolveHandler: (id) => handlers[id],
    │        saveSnapshot: (s) => writeFile('.bluecode/state.json', JSON.stringify(s)),
    │      })
    │
    └─ 7. coordinator.run(workflowConfig)
           │
           ├── Layer 0: [diff-analyze]
           │    └─ TaskRunner.runAgent(diffHandler, gitDiff)
           │         └─ generate(haiku, systemPrompt + gitDiff)
           │              └─ Vercel AI SDK → Anthropic API → diff-summary
           │
           ├── Layer 1: [rag-retrieve]
           │    └─ TaskRunner.runAgent(ragHandler, { 'diff-summary': ... })
           │         └─ (fuse.js — provider: none → 별도 처리 필요)
           │
           ├── Layer 2: [code-review]
           │    └─ TaskRunner.runAgent(reviewHandler, { 'diff-summary': ..., 'relevant-rules': ... })
           │         └─ generate(sonnet, systemPrompt + diff + rules)
           │              └─ review-result { passed: true/false }
           │
           └── Layer 3: [pr-write] (condition: review-result.passed === true)
                ├─ 조건 충족 → TaskRunner.runAgent(prHandler, ...)
                │    └─ generate(sonnet, systemPrompt + diff + review)
                │         └─ pr-url
                └─ 조건 미충족 → skippedNodes에 기록, 실행하지 않음

결과:
  WorkflowRun { status: 'completed' | 'failed', results: { ... } }
  .bluecode/state.json 업데이트 (UI 대시보드용)
```

---

## 5. 위상 정렬 시각화

```mermaid
graph TD
  diffAnalyze["diff-analyze<br/>(Layer 0)"]
  ragRetrieve["rag-retrieve<br/>(Layer 1)"]
  codeReview["code-review<br/>(Layer 2)"]
  prWrite["pr-write<br/>(Layer 3)"]

  diffAnalyze --> ragRetrieve
  diffAnalyze --> codeReview
  ragRetrieve --> codeReview
  codeReview -->|"review-result.passed === true"| prWrite
```

```
Kahn's Algorithm 진행:

Round 0: inDegree(diff-analyze)=0 → queue=[diff-analyze]
         Layer 0 = [diff-analyze]
         diff-analyze 완료 → rag-retrieve, code-review의 진입 차수 감소

Round 1: inDegree(rag-retrieve)=0 → queue=[rag-retrieve]
         inDegree(code-review)=1 (아직 rag-retrieve 대기)
         Layer 1 = [rag-retrieve]
         rag-retrieve 완료 → code-review 진입 차수 감소

Round 2: inDegree(code-review)=0 → queue=[code-review]
         Layer 2 = [code-review]
         code-review 완료 → pr-write 진입 차수 감소

Round 3: inDegree(pr-write)=0 → queue=[pr-write]
         Layer 3 = [pr-write] (조건부 실행)

Total: 4 nodes processed = 4 nodes total → 순환 없음 ✓
```

---

## 6. Coordinator 상태 전환 다이어그램

```mermaid
stateDiagram-v2
  [*] --> idle: Coordinator 생성

  idle --> running: coordinator.run(config)

  running --> completed: 모든 레이어 정상 완료
  running --> failed: 노드 실패 + onFailure block
  running --> failed: 워크플로우 타임아웃
  running --> failed: coordinator.cancel()

  completed --> idle: 다음 run() 대기
  failed --> idle: 다음 run() 대기
```

---

## 7. Implementation Steps

1. `models/adapter.ts` 확장: `GenerateResult` 타입 + `generate()` 재시도 + 토큰 반환 + AbortSignal
2. `swarm/agent-runner.ts` 신규 생성: `createAgentHandler()` + `buildPrompt()` + deps 주입
3. `swarm/coordinator.ts` 확장: `topologicalSort()` + `run()` + `cancel()` + `WorkflowRun` + 스냅샷
4. `swarm/index.ts` 업데이트: agent-runner export 추가
5. `pnpm typecheck && pnpm build && pnpm test` 통과 확인

## 8. Test Strategy

### Model Adapter

- generate() 정상 → text + tokenUsage 반환
- generate() 429 에러 → 재시도 후 성공
- generate() 3회 연속 실패 → throw
- provider: 'none' → 즉시 throw
- AbortSignal aborted → 즉시 throw (재시도 안 함)

### AgentRunner

- createAgentHandler() → AgentHandler 인터페이스 충족
- execute() 성공 → AgentResult { status: 'completed', tokenUsage }
- modelConfigKey 없음 → AgentResult { status: 'failed' }
- previousResults 주입 → 프롬프트에 포함 확인

### Coordinator

- 위상 정렬: 선형 의존성 (A→B→C) → 3 레이어
- 위상 정렬: 병렬 가능 (A, B 독립 → C) → 2 레이어
- 위상 정렬: 순환 의존성 → throw
- run(): 전체 워크플로우 완료 → WorkflowRun.status === 'completed'
- run(): 노드 실패 + block → WorkflowRun.status === 'failed'
- run(): 노드 실패 + warn → 계속 실행, results에 null
- run(): 조건 미충족 → skippedNodes에 기록
- cancel(): running tasks 전부 killed
- 스냅샷: 레이어 완료마다 saveSnapshot 호출 확인

## 9. Open Questions

- `provider: 'none'` (rag-retriever/fuse.js): AgentRunner가 generateText를 호출하면 실패함. Phase 3 (RAG)에서 별도 AgentHandler 구현이 필요. 현재는 createAgentHandler가 아닌 직접 AgentHandler 구현체를 사용.

## 10. Decision Log

| Date | Decision | Reasoning |
|------|----------|-----------|
| 2026-04-02 | AgentRunner를 함수(createAgentHandler)로 설계, 클래스가 아닌 팩토리 | AgentHandler 인터페이스를 충족하면 되므로 클래스 불필요. 테스트에서 fake handler를 직접 만들 수 있음 |
| 2026-04-02 | Coordinator.run()이 동기적으로 완료될 때까지 await | `bluecode push`가 pre-push hook이므로 결과를 기다려야 push 차단/허용 결정 가능 |
| 2026-04-02 | 위상 정렬에 Kahn's Algorithm 사용 | DFS 기반보다 레이어 분리가 자연스러움 — 같은 레이어 = 같은 BFS 라운드 = 병렬 실행 가능 |
| 2026-04-02 | resolveHandler를 deps로 주입 | Coordinator는 에이전트 정의 파일을 직접 알 필요 없음. CLI 레이어가 등록하고 주입 |
| 2026-04-02 | state.json 스냅샷을 deps.saveSnapshot으로 주입 | 파일 I/O를 Coordinator 내부에 하드코딩하면 테스트 불가. 선택적 주입으로 standalone 모드 지원 |
| 2026-04-02 | onFailure.action 평가를 Coordinator가 담당 | TaskRunner는 개별 태스크 레벨, Coordinator는 워크플로우 레벨 정책 — 관심사 분리 |
