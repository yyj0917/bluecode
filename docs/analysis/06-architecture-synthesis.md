# 06. 아키텍처 종합 — Multi-Agent Workflow Builder 설계 문서

> 기반 분석: 01-coordinator.md, 02-task-system.md, 03-swarm.md, 04-token-management.md, 05-model-adapter.md
> 작성 기준일: 2026-04-01

---

## 1. Claude Code의 멀티 에이전트 아키텍처 전체 요약

### 계층 관계

```
사용자 입력
    │
    ▼
[Coordinator / Orchestrator Layer]
  coordinatorMode.ts — 오케스트레이터 모드 판별 + 시스템 프롬프트 주입
    │
    ▼
[Swarm / Team Layer]
  Swarm: TeamCreateTool → TeammateExecutor → Backend(InProcess|Tmux|iTerm)
  단일 Agent: AgentTool → runAgent() → 독립 LLM 루프
    │
    ▼
[Task Registry Layer]
  AppState.tasks — TaskType별 상태 머신 관리
  (local_agent | in_process_teammate | remote_agent | local_bash | dream ...)
    │
    ▼
[Agent Execution Layer]
  runAgent() — 독립 메시지 히스토리 + 도구 풀
  runInProcessTeammate() — AsyncLocalStorage 컨텍스트 격리
    │
    ▼
[Model Adapter Layer]
  getAnthropicClient() — 프로바이더 분기 (1P | Bedrock | Vertex | Foundry)
  withRetry() — Exponential Backoff + 429/529/폴백 모델 전환
  queryModel() — 스트리밍 처리 + idle 워치독
    │
    ▼
[Tool Layer]
  Read | Write | Edit | Bash | Grep | Glob | AgentTool | SendMessageTool | ...
```

### 데이터 흐름 다이어그램 (Mermaid)

```mermaid
sequenceDiagram
    participant U as 사용자
    participant C as Coordinator<br/>(Orchestrator LLM)
    participant TR as Task Registry<br/>(AppState.tasks)
    participant A as Agent<br/>(runAgent)
    participant MB as Mailbox<br/>(파일 기반)
    participant MA as Model Adapter<br/>(getAnthropicClient)

    U->>C: 사용자 요청
    C->>TR: registerTask(localAgentTask)
    C->>A: AgentTool.call() → runAgent()
    A->>MA: queryModel() stream
    MA-->>A: StreamChunk (text/tool_use)
    A-->>TR: updateTaskState(progress)
    A->>MB: enqueueAgentNotification (XML)
    MB-->>C: task-notification (user-role message)
    C->>C: Synthesis — 결과 분석 + 다음 스펙 작성
    C->>A: SendMessageTool or 새 AgentTool
    A-->>TR: completeAgentTask() / failAgentTask()
    TR-->>U: UI 업데이트
```

### 핵심 불변 원칙

1. **워커는 부모 컨텍스트를 볼 수 없다** — 프롬프트가 모든 정보를 담아야 한다(자급자족 원칙)
2. **Synthesis는 코디네이터가 직접 수행한다** — 결과를 그대로 패스스루하면 안 된다
3. **읽기는 병렬, 쓰기는 직렬** — 동일 파일셋에 대한 쓰기 작업은 한 번에 하나
4. **상태 전환에 가드 조건** — terminal 상태(completed/failed/killed)에서는 다른 상태로 전환하지 않는다
5. **에러 격리** — 한 에이전트의 실패가 전체 시스템에 전파되어선 안 된다

---

## 2. 내 프로젝트(Multi-Agent Workflow Builder)에 차용할 핵심 패턴 목록

### 2-1. Synthesis 원칙 (출처: 01-coordinator.md)

**내용**: 오케스트레이터가 에이전트 결과를 받으면 직접 이해하고 구체적인 스펙(파일 경로, 실행 파라미터, 완료 기준)을 작성한 후에만 다음 에이전트에 전달.

**적용 방법**: 워크플로우 노드(Node) 간 전환 시, 이전 노드 결과를 그대로 다음 노드에 넘기지 않는다. 오케스트레이터 LLM이 결과를 분석하여 다음 노드의 입력 파라미터를 명시적으로 생성하는 `SynthesisStep`을 삽입한다.

### 2-2. 에이전트 정의 패턴 (출처: 01-coordinator.md)

**내용**: `AgentDefinition` 구조 — agentType, whenToUse, tools allowlist/denylist, model, getSystemPrompt(ctx) 함수형 정의.

**적용 방법**: 각 워크플로우 노드가 `NodeDefinition` 타입을 구현. `whenToUse` 설명으로 오케스트레이터가 어떤 노드를 선택할지 판단. `getSystemPrompt(ctx)`로 런타임 컨텍스트를 반영한 동적 시스템 프롬프트 생성.

### 2-3. Task 상태 머신 설계 (출처: 02-task-system.md)

**내용**: `TaskStateBase` + `TaskStatus(pending/running/completed/failed/killed)` + `isTerminalTaskStatus()` + `updateTaskState()` 가드 패턴.

**적용 방법**: 각 에이전트 실행 인스턴스를 `ExecutionTask`로 모델링. 불변 상태 업데이트 패턴과 `notified` 원자적 플립을 그대로 차용. React Context나 Zustand로 `AppState.tasks` 역할을 구현.

### 2-4. AbortController 계층화 (출처: 02-task-system.md, 03-swarm.md)

**내용**: 부모-자식 AbortController로 종료 전파. InProcessTeammate는 `abortController`(전체 종료)와 `currentWorkAbortController`(현재 턴만 중단) 이중화.

**적용 방법**: 워크플로우 실행에 부모 AbortController, 각 에이전트에 독립 AbortController. 워크플로우 취소 시 하위 에이전트 모두 cascade 중단 또는 독립 실행 유지를 선택 가능하게 설계.

### 2-5. fire-and-forget + Mailbox 비동기 통신 (출처: 03-swarm.md)

**내용**: `startInProcessTeammate()`를 await 없이 호출 → Node.js 이벤트 루프의 협력적 멀티태스킹. 에이전트 간 통신은 파일 기반 Mailbox + 500ms 폴링.

**적용 방법**: 웹앱에서는 파일 시스템 대신 데이터베이스(Redis pub/sub 또는 PostgreSQL LISTEN/NOTIFY)로 Mailbox 대체. 에이전트를 fire-and-forget Promise로 실행하고 완료 이벤트를 SSE로 클라이언트에 푸시.

### 2-6. 에러 격리 패턴 (출처: 03-swarm.md)

**내용**: spawn 시 try-catch로 생성 실패 격리, 실행 루프의 `.catch()` 처리, pane 생성과 실행 분리.

**적용 방법**: 각 에이전트 루프를 `Promise.catch()`로 감싸 에러를 해당 노드의 `status: 'failed'`로만 기록. 워크플로우 전체는 계속 실행 가능. 실패 노드에 retry 정책 부착.

### 2-7. 토큰 추적 및 비용 계산 (출처: 04-token-management.md)

**내용**: `StoredCostState` — 모델별 inputTokens/outputTokens/cacheReadInputTokens/cacheCreationInputTokens/costUSD 누적. `tokensToUSDCost()` 공식.

**적용 방법**: 에이전트 ID와 모델 키로 이중 인덱싱된 `SessionTokenState`를 Zustand 스토어에 유지. 각 API 응답의 `usage` 필드를 파싱해 실시간 비용 대시보드에 표시.

### 2-8. 컨텍스트 윈도우 경고 상태 (출처: 04-token-management.md)

**내용**: `calculateTokenWarningState()` — autoCompactThreshold, warningThreshold, blockingLimit 세 단계.

**적용 방법**: 각 에이전트의 컨텍스트 사용량을 모니터링. 80% 초과 시 UI 경고, 95% 초과 시 자동 컨텍스트 압축 또는 새 에이전트 스폰으로 핸들오프.

### 2-9. 멀티 프로바이더 어댑터 (출처: 05-model-adapter.md)

**내용**: `getAnthropicClient()` — 환경변수로 Anthropic/Bedrock/Vertex/Foundry 분기. `ModelAdapter` 인터페이스로 통일.

**적용 방법**: `ModelAdapter` 인터페이스를 정의하고 AnthropicAdapter, OpenAIAdapter를 각각 구현. 워크플로우 노드마다 다른 프로바이더/모델 할당 가능. 팩토리 함수로 런타임에 선택.

### 2-10. Exponential Backoff + 폴백 모델 (출처: 05-model-adapter.md)

**내용**: `withRetry()` — BASE_DELAY 500ms, 25% jitter, 최대 32초, 연속 529 3회 시 fallbackModel로 전환. `FallbackTriggeredError` 패턴.

**적용 방법**: API 호출 레이어에 동일한 재시도 로직 구현. 비용 예산 초과 시 더 저렴한 모델로 자동 다운그레이드하는 `BudgetPolicy` 추가(Claude Code에는 없는 기능).

### 2-11. 의존성 주입 패턴 (출처: 05-model-adapter.md)

**내용**: `QueryDeps` 타입 + `productionDeps()` — callModel, microcompact, autocompact를 주입 가능하게.

**적용 방법**: 핵심 오케스트레이터 함수가 `deps` 파라미터를 받도록 설계. 테스트에서 fake adapter를 주입해 API 호출 없이 전체 워크플로우 흐름 테스트.

### 2-12. UI 메시지 상한 (출처: 02-task-system.md)

**내용**: `TEAMMATE_MESSAGES_UI_CAP = 50` — 인메모리 UI 미러는 최근 50개만 유지. 전체 대화는 디스크 transcript.

**적용 방법**: 각 에이전트의 UI 표시용 메시지는 최근 N개만 React state에 유지. 전체 히스토리는 데이터베이스에 저장하고 필요 시 페이지네이션으로 로드.

---

## 3. Claude Code와 내 프로젝트의 차이점

### 3-1. CLI vs 웹앱

| 항목 | Claude Code (CLI) | 내 프로젝트 (웹앱) |
|------|-------------------|-------------------|
| 실행 환경 | Node.js 프로세스 (서버) | 브라우저 + Next.js 서버 |
| 에이전트 격리 | AsyncLocalStorage, 별도 프로세스 | HTTP 경계, 별도 Worker/Container |
| 통신 채널 | 파일 시스템 Mailbox, Unix Domain Socket | Redis pub/sub, SSE, WebSocket |
| 상태 저장 | 인메모리 AppState + 세션 파일 | 데이터베이스 (PostgreSQL/Redis) |
| UI | ink (React in terminal) | React (브라우저) |
| 실시간 업데이트 | 터미널 리렌더링 | SSE / WebSocket push |

**설계 변경**: 파일 기반 Mailbox → 데이터베이스 기반 메시지 큐. `writeToMailbox()` → `await db.messageQueue.push()`. Polling 루프 → SSE로 클라이언트에 실시간 푸시.

### 3-2. 단일 모델 vs 멀티 모델

| 항목 | Claude Code | 내 프로젝트 |
|------|-------------|-------------|
| 모델 선택 | 세션당 하나 (override 가능) | 노드별로 독립 설정 |
| 프로바이더 | Anthropic + Bedrock/Vertex/Foundry | Anthropic + OpenAI + 추가 확장 |
| 비용 정책 | 사용자 수동 관리 | BudgetPolicy + 자동 다운그레이드 |
| 모델 폴백 | 529 에러 시 자동 전환 | 비용/에러 양방향 폴백 |

**설계 변경**: `getMainLoopModel()` 단일 함수 → 노드별 `NodeDefinition.model` 필드. `ModelAdapter` 인터페이스가 프로바이더 차이를 추상화. `BudgetPolicy`로 비용 기반 자동 다운그레이드 추가.

### 3-3. 이 차이에서 오는 설계 변경 사항

**비동기 실행 모델 변경**:
- Claude Code: Node.js 이벤트 루프 내 fire-and-forget Promise
- 내 프로젝트: 장기 실행 작업은 별도 Worker(Bull/BullMQ) 또는 서버리스 함수로 분리. 클라이언트는 SSE로 진행 상황 수신.

**상태 영속성 필수화**:
- Claude Code: 세션 파일(.json) + 인메모리
- 내 프로젝트: 모든 태스크 상태를 DB에 영속화. 서버 재시작 후에도 실행 중 워크플로우 복원 가능.

**사용자 격리**:
- Claude Code: 단일 사용자 CLI
- 내 프로젝트: 다중 사용자 → 워크플로우/태스크에 `userId` + `workspaceId` 추가. Row-level security 적용.

**권한 모델**:
- Claude Code: 로컬 파일시스템 권한 + 사용자 확인 UI
- 내 프로젝트: API 키 관리, 비용 한도, 도구 허용/차단을 워크스페이스 설정으로 관리.

---

## 4. 내 프로젝트의 최종 아키텍처 제안

### 4-1. 폴더 구조

```
multi-agent-workflow-builder/
├── app/                          # Next.js App Router
│   ├── (auth)/                   # 인증 라우트
│   ├── (dashboard)/              # 대시보드
│   │   ├── workflows/            # 워크플로우 목록/편집
│   │   └── executions/           # 실행 이력
│   └── api/
│       ├── workflows/            # 워크플로우 CRUD
│       ├── executions/           # 실행 시작/중단
│       │   └── [id]/stream/      # SSE 스트림 엔드포인트
│       └── agents/               # 에이전트 상태 조회
│
├── lib/
│   ├── ai/                       # Model Adapter Layer (05-model-adapter.md)
│   │   ├── types.ts              # ModelAdapter, StreamChunk 인터페이스
│   │   ├── anthropic-adapter.ts  # Anthropic 구현
│   │   ├── openai-adapter.ts     # OpenAI 구현
│   │   ├── adapter-factory.ts    # 프로바이더별 팩토리
│   │   └── with-retry.ts         # Exponential Backoff 재시도 엔진
│   │
│   ├── orchestrator/             # Coordinator Layer (01-coordinator.md)
│   │   ├── types.ts              # NodeDefinition, WorkflowDefinition
│   │   ├── orchestrator.ts       # 메인 오케스트레이션 루프
│   │   ├── synthesis.ts          # Synthesis 단계 (결과 분석 + 다음 스펙 생성)
│   │   └── routing.ts            # 어떤 노드를 실행할지 LLM 라우팅
│   │
│   ├── tasks/                    # Task System Layer (02-task-system.md)
│   │   ├── types.ts              # TaskState, TaskStatus, TaskType
│   │   ├── task-registry.ts      # 태스크 등록/조회/업데이트
│   │   ├── task-state-machine.ts # 상태 전환 가드 + updateTaskState
│   │   └── stop-task.ts          # 태스크 중단 + 에러 코드
│   │
│   ├── execution/                # Agent Execution Layer (03-swarm.md)
│   │   ├── types.ts              # ExecutionContext, AgentConfig
│   │   ├── executor.ts           # AgentExecutor 인터페이스
│   │   ├── in-process-executor.ts # 인프로세스 실행 (개발/테스트용)
│   │   ├── worker-executor.ts    # Bull/BullMQ 기반 Worker 실행
│   │   └── message-queue.ts      # Mailbox 대체: Redis 기반 메시지 큐
│   │
│   ├── token/                    # Token Management Layer (04-token-management.md)
│   │   ├── types.ts              # AgentTokenUsage, SessionTokenState
│   │   ├── tracker.ts            # 토큰 추적 + 비용 계산
│   │   ├── budget-policy.ts      # BudgetPolicy + 자동 모델 다운그레이드
│   │   └── context-window.ts     # 컨텍스트 윈도우 경고 상태 계산
│   │
│   └── db/                       # 데이터베이스 레이어
│       ├── schema.ts             # Drizzle/Prisma 스키마
│       └── queries/              # 쿼리 함수들
│
├── components/                   # React 컴포넌트
│   ├── workflow/
│   │   ├── workflow-canvas.tsx   # 노드 에디터 (ReactFlow)
│   │   └── node-config.tsx       # 노드 설정 패널
│   └── execution/
│       ├── execution-panel.tsx   # 실행 상태 패널
│       ├── agent-log.tsx         # 에이전트별 로그 (최근 50개)
│       └── cost-dashboard.tsx    # 비용 대시보드
│
├── stores/                       # Zustand 스토어 (AppState 역할)
│   ├── execution-store.ts        # 실행 중 태스크 상태
│   └── token-store.ts            # 토큰 사용량 실시간 집계
│
└── workers/                      # BullMQ Worker (별도 프로세스)
    └── agent-worker.ts           # 에이전트 실행 Worker
```

### 4-2. 핵심 타입 정의

```typescript
// lib/orchestrator/types.ts — 01-coordinator.md에서 추출

export type NodeDefinition = {
  nodeType: string                              // 'researcher' | 'writer' | 'verifier' | ...
  whenToUse: string                             // 오케스트레이터가 라우팅 판단에 사용
  provider: 'anthropic' | 'openai'
  model: string                                 // 기본 모델
  fallbackModel?: string                        // 429/529 폴백
  tools?: string[]                              // allowlist ('*' = 모두)
  disallowedTools?: string[]                    // denylist
  getSystemPrompt: (ctx: NodeContext) => string // 동적 시스템 프롬프트
  background?: boolean                          // true = 즉시 백그라운드
  omitWorkflowContext?: boolean                 // 빠른 특화 노드용 (토큰 절약)
  source: 'built-in' | 'user' | 'workspace'
}

export type NodeContext = {
  workflowId: string
  executionId: string
  availableTools: string[]
  previousResults?: Record<string, string>      // 이전 노드 결과 (합성 후)
}

export type WorkflowDefinition = {
  id: string
  name: string
  nodes: NodeDefinition[]
  edges: WorkflowEdge[]                         // 노드 간 연결 정의
  budgetPolicy?: BudgetPolicy
}
```

```typescript
// lib/tasks/types.ts — 02-task-system.md에서 추출

export type TaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'killed'

export type TaskType = 'agent' | 'tool_call' | 'synthesis' | 'workflow'

export type TaskStateBase = {
  id: string
  type: TaskType
  status: TaskStatus
  description: string
  workflowId: string
  executionId: string
  userId: string                    // 다중 사용자 격리
  nodeType: string
  startTime: number
  endTime?: number
  notified: boolean                 // 중복 알림 방지
  outputOffset: number              // 스트리밍 출력 읽기 오프셋
}

export type AgentTaskState = TaskStateBase & {
  type: 'agent'
  agentId: string
  prompt: string                    // 자급자족 프롬프트
  model: string
  provider: 'anthropic' | 'openai'
  abortController?: AbortController
  result?: AgentResult
  error?: string
  tokenUsage?: AgentTokenUsage
  pendingMessages: string[]
  uiMessages: AgentMessage[]        // 최근 UI_MESSAGES_CAP개만 유지
  isIdle: boolean
}

export type AgentResult = {
  status: 'completed' | 'failed' | 'killed'
  output: string
  tokenUsage: AgentTokenUsage
  durationMs: number
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'killed'
}
```

```typescript
// lib/ai/types.ts — 05-model-adapter.md에서 추출

export interface ModelAdapterConfig {
  provider: 'anthropic' | 'openai' | 'bedrock' | 'vertex'
  model: string
  fallbackModel?: string
  maxRetries?: number
  timeoutMs?: number
  budgetPolicy?: BudgetPolicy
}

export interface StreamChunk {
  type: 'text_delta' | 'tool_use_start' | 'tool_input_delta' | 'tool_use_stop' | 'message_stop' | 'error'
  delta?: string
  toolName?: string
  toolInputDelta?: string
  toolUseId?: string
  error?: string
  usage?: ApiUsage
}

export interface ModelAdapter {
  readonly provider: string
  readonly model: string
  stream(params: {
    messages: Message[]
    systemPrompt?: string
    tools?: ToolSchema[]
    signal?: AbortSignal
    deps?: AdapterDeps               // 의존성 주입 (테스트용)
  }): AsyncGenerator<StreamChunk, void>
}

// 의존성 주입 — 05-model-adapter.md의 QueryDeps 패턴
export type AdapterDeps = {
  callAPI: typeof defaultCallAPI
  uuid: () => string
}
```

```typescript
// lib/token/types.ts — 04-token-management.md에서 추출

export type ApiUsage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  web_search_requests?: number
}

export type AgentTokenUsage = {
  agentId: string
  model: string
  provider: string
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  webSearchRequests: number
  costUSD: number
  turnCount: number
  startedAt: number
  lastUpdatedAt: number
}

export type SessionTokenState = {
  executionId: string
  totalCostUSD: number
  byAgent: Map<string, AgentTokenUsage>
  byModel: Map<string, AgentTokenUsage>
}

export type BudgetPolicy = {
  softLimitUSD: number              // 초과 시 경고 + 모델 다운그레이드
  hardLimitUSD: number              // 초과 시 실행 차단
  modelFallbackChain: string[]      // 순서대로 더 저렴한 모델
}
```

### 4-3. 구현 순서 (Phase별)

**Phase 1: 기반 레이어 (1-2주)**

목표: 단일 에이전트 실행 + 토큰 추적이 작동하는 최소 구현.

1. `lib/ai/types.ts` — ModelAdapter 인터페이스 정의
2. `lib/ai/anthropic-adapter.ts` — Anthropic 구현 + 스트리밍
3. `lib/ai/with-retry.ts` — Exponential Backoff 재시도 엔진
4. `lib/tasks/types.ts` — TaskStateBase, TaskStatus, AgentTaskState
5. `lib/tasks/task-state-machine.ts` — updateTaskState + 가드 패턴
6. `lib/token/tracker.ts` — 토큰 추적 + 비용 계산
7. `app/api/executions/[id]/stream/route.ts` — SSE 엔드포인트

**Phase 2: 오케스트레이터 레이어 (2-3주)**

목표: 멀티 노드 워크플로우 실행.

1. `lib/orchestrator/types.ts` — NodeDefinition, WorkflowDefinition
2. `lib/orchestrator/synthesis.ts` — 결과 합성 + 다음 노드 스펙 생성
3. `lib/orchestrator/orchestrator.ts` — 메인 오케스트레이션 루프
4. `lib/orchestrator/routing.ts` — LLM 기반 노드 라우팅
5. `lib/execution/message-queue.ts` — Redis 기반 에이전트 간 메시지 큐
6. `stores/execution-store.ts` — Zustand 실행 상태 관리

**Phase 3: UI 레이어 (1-2주)**

목표: 워크플로우 편집 + 실행 모니터링 UI.

1. `components/workflow/workflow-canvas.tsx` — ReactFlow 기반 노드 에디터
2. `components/execution/execution-panel.tsx` — 실행 상태 패널
3. `components/execution/agent-log.tsx` — 에이전트별 로그 (최근 50개)
4. `components/execution/cost-dashboard.tsx` — 비용 대시보드

**Phase 4: 고급 기능 (2주+)**

목표: 멀티 프로바이더, 예산 정책, 에러 복구.

1. `lib/ai/openai-adapter.ts` — OpenAI 구현
2. `lib/token/budget-policy.ts` — 비용 기반 자동 다운그레이드
3. `lib/token/context-window.ts` — 컨텍스트 윈도우 경고 상태
4. `workers/agent-worker.ts` — BullMQ Worker (장기 실행 지원)
5. 워크플로우 영속화 + 재개(Resume) 기능

### 4-4. 의존성 관계 다이어그램 (Mermaid)

```mermaid
graph TD
    A[app/api/executions] --> B[lib/orchestrator/orchestrator]
    A --> C[lib/tasks/task-registry]
    A --> D[lib/execution/executor]

    B --> E[lib/orchestrator/synthesis]
    B --> F[lib/orchestrator/routing]
    B --> C
    B --> D

    D --> G[lib/ai/adapter-factory]
    D --> H[lib/execution/message-queue]
    D --> C

    G --> I[lib/ai/anthropic-adapter]
    G --> J[lib/ai/openai-adapter]

    I --> K[lib/ai/with-retry]
    J --> K

    C --> L[lib/tasks/task-state-machine]

    D --> M[lib/token/tracker]
    M --> N[lib/token/budget-policy]

    E --> G

    subgraph "AI Layer"
        G
        I
        J
        K
    end

    subgraph "Orchestration Layer"
        B
        E
        F
    end

    subgraph "Task Layer"
        C
        L
    end

    subgraph "Token Layer"
        M
        N
    end

    subgraph "Execution Layer"
        D
        H
    end
```

---

## 5. 바로 구현 시작할 수 있는 체크리스트

### Phase 1에서 만들 파일 목록

| 파일 | 핵심 내용 한 줄 요약 |
|------|---------------------|
| `lib/ai/types.ts` | ModelAdapter 인터페이스, StreamChunk 유니온 타입, AdapterDeps 의존성 주입 타입 정의 |
| `lib/ai/with-retry.ts` | 500ms 베이스 + 25% jitter Exponential Backoff, 429/529/5xx 재시도, FallbackTriggeredError |
| `lib/ai/anthropic-adapter.ts` | AnthropicAdapter 클래스 — stream() AsyncGenerator, parseEvent(), shouldRetry() |
| `lib/ai/adapter-factory.ts` | provider 문자열로 적절한 adapter 인스턴스를 생성하는 팩토리 함수 |
| `lib/tasks/types.ts` | TaskStatus(5개), TaskStateBase, AgentTaskState, isTerminalTaskStatus() |
| `lib/tasks/task-state-machine.ts` | updateTaskState() 가드 패턴, notified 원자적 플립, terminal 상태 보호 |
| `lib/tasks/task-registry.ts` | Map 기반 태스크 저장소 + registerTask/updateTask/getTask/getAllTasks CRUD |
| `lib/token/types.ts` | ApiUsage, AgentTokenUsage, SessionTokenState, BudgetPolicy, ModelCosts 타입 |
| `lib/token/tracker.ts` | recordUsage() — 에이전트별 + 모델별 이중 인덱싱, calculateCost() 비용 계산 공식 |
| `app/api/executions/route.ts` | 실행 시작 POST 엔드포인트 — 워크플로우 ID 받아 오케스트레이터 실행 시작 |
| `app/api/executions/[id]/stream/route.ts` | SSE 엔드포인트 — ReadableStream으로 StreamChunk를 `data: {...}\n\n` 형식 푸시 |
| `stores/execution-store.ts` | Zustand 스토어 — tasks Map, tokenState, startExecution/updateTask/stopTask 액션 |

### Phase 1 완료 기준

- [ ] 단일 에이전트가 Anthropic API를 호출하고 스트리밍 응답을 받는다
- [ ] 에이전트 상태(pending → running → completed/failed)가 태스크 레지스트리에 기록된다
- [ ] SSE 엔드포인트로 클라이언트가 실시간으로 스트리밍 청크를 받는다
- [ ] 각 API 호출의 토큰 사용량과 비용이 추적된다
- [ ] 429 에러 시 Exponential Backoff으로 자동 재시도된다
- [ ] AbortController로 실행 중 에이전트를 중단할 수 있다
- [ ] 에이전트 실패 시 전체 실행이 중단되지 않는다(에러 격리)

---

## 참고: Claude Code 분석 파일 → 내 프로젝트 매핑 요약

| Claude Code 분석 | 핵심 추출 패턴 | 내 프로젝트 적용 위치 |
|---|---|---|
| 01-coordinator.md | Synthesis 원칙, 자급자족 프롬프트, AgentDefinition | `lib/orchestrator/` |
| 02-task-system.md | TaskStateBase, 상태 가드, AbortController 계층화, UI 캡 | `lib/tasks/` |
| 03-swarm.md | fire-and-forget, 에러 격리, Mailbox 통신 | `lib/execution/` |
| 04-token-management.md | 비용 계산 공식, 컨텍스트 경고 상태, 모델별 집계 | `lib/token/` |
| 05-model-adapter.md | ModelAdapter 인터페이스, withRetry, 의존성 주입 | `lib/ai/` |
