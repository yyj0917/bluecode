# 02. Task System 분석

> 분석 대상: `src/tasks/`, `src/Task.ts`
> 분석 기준일: 2026-04-01

---

## 1. 태스크 타입 정의

### 1.1 TaskStateBase (모든 태스크의 공통 베이스)

`src/Task.ts`에 정의된 공통 베이스 타입. 모든 구체 태스크 타입은 이를 `&`(교차 타입)으로 확장한다.

```typescript
// src/Task.ts
export type TaskStateBase = {
  id: string
  type: TaskType
  status: TaskStatus
  description: string
  toolUseId?: string          // 이 태스크를 spawn한 tool_use 블록 ID
  startTime: number           // Unix timestamp (ms)
  endTime?: number            // 종료 시 설정
  totalPausedMs?: number      // 일시정지된 누적 시간
  outputFile: string          // 출력 결과 파일 경로
  outputOffset: number        // 출력 파일의 현재 읽기 오프셋
  notified: boolean           // 완료 알림이 모델에 전달됐는지 여부
}
```

### 1.2 TaskType (태스크 종류 열거)

```typescript
export type TaskType =
  | 'local_bash'           // 로컬 셸 명령어 실행 (백워드 호환성으로 'local_bash' 유지)
  | 'local_agent'          // 로컬 백그라운드 에이전트 (별도 async 루프)
  | 'remote_agent'         // 원격 Claude.ai 클라우드 세션
  | 'in_process_teammate'  // 같은 프로세스 내 팀메이트 (AsyncLocalStorage 격리)
  | 'local_workflow'       // 로컬 워크플로우
  | 'monitor_mcp'          // MCP 모니터링 태스크
  | 'dream'                // 백그라운드 자율 메모리 통합 에이전트
```

### 1.3 TaskStatus (생명주기 상태)

```typescript
export type TaskStatus =
  | 'pending'     // 생성됨, 아직 실행 전
  | 'running'     // 실행 중
  | 'completed'   // 정상 완료
  | 'failed'      // 오류로 실패
  | 'killed'      // 외부에서 강제 종료

// 터미널 상태 판별 함수
export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'killed'
}
```

### 1.4 태스크 ID 접두사 규칙

```typescript
const TASK_ID_PREFIXES: Record<string, string> = {
  local_bash:            'b',   // 'b' - 백워드 호환성 유지
  local_agent:           'a',
  remote_agent:          'r',
  in_process_teammate:   't',
  local_workflow:        'w',
  monitor_mcp:           'm',
  dream:                 'd',
}
// ID 형식: {prefix}{8자리 랜덤 소문자/숫자}
// 예: a3x7kp2m9f
// 36^8 ≈ 2.8조 가지 → brute-force symlink 공격 방어 충분
```

### 1.5 Task 인터페이스 (다형적 kill)

```typescript
export type Task = {
  name: string
  type: TaskType
  kill(taskId: string, setAppState: SetAppState): Promise<void>
}
```

모든 태스크 구현체는 이 인터페이스를 구현한다. `spawn`과 `render`는 과거에 있었지만 제거됐고, 현재는 `kill`만 다형적으로 호출된다.

---

## 2. 태스크 종류별 차이

### 2.1 LocalShellTask (`local_bash`)

**용도**: LLM이 Bash 도구를 통해 로컬 셸 명령어를 실행할 때.

```typescript
// src/tasks/LocalShellTask/guards.ts
export type LocalShellTaskState = TaskStateBase & {
  type: 'local_bash'
  command: string                       // 실행된 명령어
  result?: { code: number; interrupted: boolean }
  completionStatusSentInAttachment: boolean
  shellCommand: ShellCommand | null     // 실제 프로세스 핸들
  unregisterCleanup?: () => void
  cleanupTimeoutId?: NodeJS.Timeout
  lastReportedTotalLines: number        // 출력 라인 변화 추적용
  isBackgrounded: boolean               // true = 백그라운드로 전환됨
  agentId?: AgentId                     // 이 태스크를 생성한 에이전트 ID
  kind?: 'bash' | 'monitor'            // UI 표시 방식 ('monitor': 설명 표시)
}
```

**실행 환경**: 로컬 머신, 별도 자식 프로세스로 실행. `shellCommand`가 실제 OS 프로세스를 가리킨다.

**특이사항**:
- `kill` 시 exit code 137 알림이 억제됨 (노이즈 방지)
- `agentId`로 에이전트 종료 시 orphan bash 태스크를 정리함

### 2.2 LocalAgentTask (`local_agent`)

**용도**: AgentTool이 백그라운드 에이전트를 spawn할 때. 서브에이전트, coordinator 모드의 ant 에이전트 등.

```typescript
// src/tasks/LocalAgentTask/LocalAgentTask.tsx
export type LocalAgentTaskState = TaskStateBase & {
  type: 'local_agent'
  agentId: string
  prompt: string
  selectedAgent?: AgentDefinition
  agentType: string                      // 'main-session' | 'general-purpose' | 커스텀
  model?: string
  abortController?: AbortController     // 런타임 전용 (직렬화 안 됨)
  unregisterCleanup?: () => void
  error?: string
  result?: AgentToolResult
  progress?: AgentProgress              // 도구 사용 수, 토큰 수, 최근 활동
  retrieved: boolean
  messages?: Message[]                  // UI 전사본 (디스크 전체본과 다름)
  lastReportedToolCount: number
  lastReportedTokenCount: number
  isBackgrounded: boolean               // false = 포그라운드 실행 중
  pendingMessages: string[]             // SendMessage로 큐잉된 메시지
  retain: boolean                       // UI가 태스크를 "잡고 있는" 상태
  diskLoaded: boolean                   // 디스크 JSONL 부트스트랩 완료 여부
  evictAfter?: number                   // 이 시간 이후 GC 가능
}
```

**실행 환경**: 같은 Node.js 프로세스, 별도 async 루프. `abortController`로 중단 가능.

**포그라운드/백그라운드 전환**:
- `registerAgentForeground()`: `isBackgrounded: false`로 시작, 일정 시간 후 자동 백그라운드화 가능
- `registerAsyncAgent()`: `isBackgrounded: true`로 즉시 백그라운드 시작

**출력 저장**: `initTaskOutputAsSymlink`로 에이전트 트랜스크립트 파일로 심볼릭 링크.

### 2.3 RemoteAgentTask (`remote_agent`)

**용도**: Claude.ai 클라우드 원격 세션을 spawn할 때. ultraplan, ultrareview, autofix-pr 등.

```typescript
// src/tasks/RemoteAgentTask/RemoteAgentTask.tsx
export type RemoteAgentTaskState = TaskStateBase & {
  type: 'remote_agent'
  remoteTaskType: RemoteTaskType        // 'remote-agent' | 'ultraplan' | 'ultrareview' | 'autofix-pr' | 'background-pr'
  remoteTaskMetadata?: RemoteTaskMetadata
  sessionId: string                     // CCR(Claude Cloud Runtime) 세션 ID
  command: string
  title: string
  todoList: TodoList                    // 리모트가 작성한 할 일 목록 (UI 표시용)
  log: SDKMessage[]                     // 리모트 세션 이벤트 스트림
  isLongRunning?: boolean               // 첫 result 이후에도 종료 안 함
  pollStartedAt: number                 // 폴링 시작 시간 (재개 시 타임아웃 계산용)
  isRemoteReview?: boolean
  reviewProgress?: { stage?: 'finding' | 'verifying' | 'synthesizing'; bugsFound: number; ... }
  isUltraplan?: boolean
  ultraplanPhase?: 'needs_input' | 'plan_ready'  // 주의 필요 상태
}

const REMOTE_TASK_TYPES = ['remote-agent', 'ultraplan', 'ultrareview', 'autofix-pr', 'background-pr']
```

**실행 환경**: 완전히 별도의 원격 서버(CCR). 로컬은 HTTP 폴링으로 상태를 추적한다.

**폴링 메커니즘**: `startRemoteSessionPolling()`으로 CCR API를 주기적으로 쿼리. `completionCheckers` Map을 통해 태스크 타입별 커스텀 완료 판별 로직 등록 가능.

**재개(--resume)**: 세션 사이드카(JSON 파일)에 메타데이터를 영속화하고, 재시작 시 `restoreRemoteAgentTasks()`로 복원 + 폴링 재시작.

### 2.4 InProcessTeammateTask (`in_process_teammate`)

**용도**: Swarm/Team 기능에서 리더가 팀메이트를 spawn할 때. 팀 내 여러 에이전트가 협력하는 구조.

```typescript
// src/tasks/InProcessTeammateTask/types.ts
export type TeammateIdentity = {
  agentId: string           // e.g. "researcher@my-team"
  agentName: string         // e.g. "researcher"
  teamName: string
  color?: string
  planModeRequired: boolean
  parentSessionId: string   // 리더(Leader)의 세션 ID
}

export type InProcessTeammateTaskState = TaskStateBase & {
  type: 'in_process_teammate'
  identity: TeammateIdentity
  prompt: string
  model?: string
  selectedAgent?: AgentDefinition
  abortController?: AbortController          // 팀메이트 전체 kill용
  currentWorkAbortController?: AbortController  // 현재 턴만 abort용
  unregisterCleanup?: () => void
  awaitingPlanApproval: boolean
  permissionMode: PermissionMode
  error?: string
  result?: AgentToolResult
  progress?: AgentProgress
  messages?: Message[]                       // 최대 TEAMMATE_MESSAGES_UI_CAP(50)개만 유지
  inProgressToolUseIDs?: Set<string>
  pendingUserMessages: string[]              // 사용자가 팀메이트에게 직접 보낸 메시지 큐
  spinnerVerb?: string                       // UI 애니메이션용
  pastTenseVerb?: string
  isIdle: boolean                            // 현재 작업 없이 대기 중
  shutdownRequested: boolean
  onIdleCallbacks?: Array<() => void>        // 폴링 없이 idle 감지용
  lastReportedToolCount: number
  lastReportedTokenCount: number
}

// 메모리 관리: UI 미러는 최근 50개만 유지
export const TEAMMATE_MESSAGES_UI_CAP = 50
```

**실행 환경**: 같은 Node.js 프로세스, AsyncLocalStorage로 컨텍스트 격리. `runWithAgentContext()`와 `AsyncLocalStorage`를 통해 각 팀메이트의 실행 컨텍스트를 분리.

**abortController 이중화**:
- `abortController`: 팀메이트 전체를 종료
- `currentWorkAbortController`: 현재 작업 턴만 중단 (팀메이트 자체는 살아있어 다음 작업 대기 가능)

**메모리 최적화**: 프로덕션에서 292개 에이전트가 2분 내 실행되어 36.8GB RSS에 도달한 사례가 있어, `TEAMMATE_MESSAGES_UI_CAP=50`으로 UI 미러를 엄격히 제한. 전체 대화는 디스크의 agent transcript 파일에 보관.

### 2.5 태스크 종류 비교 요약

| 속성 | LocalShell | LocalAgent | RemoteAgent | InProcessTeammate |
|------|-----------|-----------|-------------|-------------------|
| 실행 위치 | 로컬 자식 프로세스 | 로컬 Node.js async | 원격 CCR 서버 | 로컬 Node.js (동일 프로세스) |
| 격리 방식 | OS 프로세스 | AbortController | HTTP 폴링 | AsyncLocalStorage |
| 재개 가능 | N | N | Y (사이드카 영속화) | N |
| 팀 개념 | N | N | N | Y (agentName@teamName) |
| 출력 저장 | TaskOutput | symlink → transcript | appendTaskOutput | symlink |
| idle 상태 | N | N | N | Y (isIdle) |

---

## 3. 태스크 실행 흐름

### 3.1 태스크 생성

```typescript
// 모든 태스크 생성의 공통 패턴 (src/Task.ts)
export function createTaskStateBase(
  id: string,
  type: TaskType,
  description: string,
  toolUseId?: string,
): TaskStateBase {
  return {
    id,
    type,
    status: 'pending',      // 생성 직후 pending
    description,
    toolUseId,
    startTime: Date.now(),
    outputFile: getTaskOutputPath(id),
    outputOffset: 0,
    notified: false,
  }
}
```

`generateTaskId(type)` → `createTaskStateBase()` → 구체 타입 필드 추가 → `registerTask(taskState, setAppState)`

### 3.2 태스크 등록 (framework.ts)

`registerTask()`는 AppState.tasks에 태스크를 추가한다. AppState는 불변 객체로, `setAppState`를 통한 함수형 업데이트 방식으로만 변경된다.

### 3.3 상태 업데이트 패턴

```typescript
// src/utils/task/framework.ts (updateTaskState 패턴)
updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
  if (task.status !== 'running') return task  // 가드 조건
  return {
    ...task,
    status: 'completed',
    result,
    endTime: Date.now(),
  }
})
```

모든 상태 변경은 이 패턴을 따른다: 가드 조건 확인 → 불변 업데이트 반환.

### 3.4 LocalAgent 완료/실패 흐름

```
AgentTool 실행
  ├── registerAsyncAgent() → status: 'pending' → 'running'
  ├── runAgent() 실행
  │    ├── 진행 중: updateAgentProgress(), updateAgentSummary()
  │    ├── 성공: completeAgentTask()
  │    │         status: 'running' → 'completed'
  │    │         evictAfter = Date.now() + PANEL_GRACE_MS  (retain 아닐 때)
  │    │         evictTaskOutput() (디스크 정리)
  │    └── 실패: failAgentTask()
  │              status: 'running' → 'failed'
  └── enqueueAgentNotification()
       → XML 알림 → model이 다음 턴에 결과 수신
```

### 3.5 결과 저장 위치

| 태스크 | 결과 저장 위치 |
|------|--------------|
| LocalShell | `task.result.code` (종료 코드), `outputFile` (출력 텍스트) |
| LocalAgent | `task.result` (AgentToolResult), `outputFile` → agent transcript symlink |
| RemoteAgent | `task.log` (SDKMessage[]), `outputFile` |
| InProcessTeammate | `task.result`, `task.messages` (최근 50개 UI 미러) |
| DreamTask | `task.turns` (DreamTurn[]), `task.filesTouched` |

---

## 4. DreamTask (백그라운드 자율 태스크)

### 4.1 목적

autoDream 서비스가 세션 기록을 읽어 메모리를 통합(consolidation)하는 백그라운드 서브에이전트. 사용자 개입 없이 자율적으로 실행되며, 기존에는 UI에서 보이지 않았던 이 에이전트를 footer pill과 Shift+Down 다이얼로그에 표시하기 위해 태스크 레지스트리에 추가했다.

```typescript
// src/tasks/DreamTask/DreamTask.ts
export type DreamPhase = 'starting' | 'updating'

export type DreamTaskState = TaskStateBase & {
  type: 'dream'
  phase: DreamPhase               // 'starting' → 'updating' (첫 Edit/Write 감지 시)
  sessionsReviewing: number       // 검토 중인 세션 수
  filesTouched: string[]          // 편집한 파일 경로 (불완전한 추적, 최소 보장)
  turns: DreamTurn[]              // 에이전트 응답 (최근 MAX_TURNS=30개)
  abortController?: AbortController
  priorMtime: number              // consolidation 락 롤백용 mtime 스냅샷
}

export type DreamTurn = {
  text: string
  toolUseCount: number
}
```

### 4.2 일반 태스크와의 차이

| 속성 | 일반 태스크 | DreamTask |
|------|-----------|-----------|
| 트리거 | 사용자/LLM 요청 | autoDream 서비스 (자율) |
| 알림 경로 | XML notification → 모델 | 없음 (UI only) |
| `notified` 초기값 | false | 즉시 true (알림 경로 없음) |
| 위상 감지 | 없음 | `starting` → `updating` |
| 결과 | AgentToolResult | turns + filesTouched |
| kill 시 추가 동작 | 없음 | `rollbackConsolidationLock(priorMtime)` |

### 4.3 자율 실행 메커니즘

```
autoDream 서비스
  └── consolidationLock 획득 (mtime 기반 파일 락)
       ├── 성공: registerDreamTask() → 태스크 등록 (status: 'running')
       │         dream 에이전트 fork → 4단계 프롬프트 실행
       │         (orient / gather / consolidate / prune)
       │         addDreamTurn() → turns 업데이트 (UI 표시)
       │         completeDreamTask() → status: 'completed'
       └── 실패/kill: rollbackConsolidationLock(priorMtime)
                      → 다음 세션에서 재시도 가능
```

### 4.4 사용자 개입 없는 실행

- 별도 `AbortController`로 독립적으로 kill 가능
- `notified: true`를 즉시 설정해 모델에게 task notification이 전달되지 않음
- consolidation lock이 분산 락 역할을 해 중복 실행 방지

---

## 5. 태스크 중단 (stopTask.ts)

### 5.1 중단 흐름

```typescript
// src/tasks/stopTask.ts
export async function stopTask(taskId, context): Promise<StopTaskResult> {
  // 1. 태스크 존재 확인
  const task = appState.tasks?.[taskId]
  if (!task) throw new StopTaskError(msg, 'not_found')

  // 2. 실행 중인지 확인
  if (task.status !== 'running')
    throw new StopTaskError(msg, 'not_running')

  // 3. 타입별 kill 구현체 조회
  const taskImpl = getTaskByType(task.type)
  if (!taskImpl) throw new StopTaskError(msg, 'unsupported_type')

  // 4. kill 실행 (각 타입별 구현 호출)
  await taskImpl.kill(taskId, setAppState)

  // 5. LocalShell은 추가 처리: exit code 137 알림 억제
  if (isLocalShellTask(task)) {
    setAppState(prev => { /* notified: true 설정 */ })
    emitTaskTerminatedSdk(taskId, 'stopped', { ... })  // SDK 이벤트 직접 발행
  }
}
```

### 5.2 오류 코드 체계

```typescript
export class StopTaskError extends Error {
  constructor(
    message: string,
    public readonly code: 'not_found' | 'not_running' | 'unsupported_type',
  ) { ... }
}
```

`code` 필드로 호출자가 실패 원인을 구분할 수 있다. `TaskStopTool`(LLM이 호출)과 SDK `stop_task` 제어 요청 양쪽에서 공유된다.

### 5.3 타입별 kill 구현

| 태스크 | kill 구현 |
|--------|---------|
| LocalShell | `shellCommand.kill()` (SIGKILL) |
| LocalAgent | `abortController.abort()` + `unregisterCleanup()` + `evictTaskOutput()` |
| RemoteAgent | 폴링 중단, 원격 세션은 별도 아카이브 |
| InProcessTeammate | `killInProcessTeammate()` (AsyncLocalStorage 컨텍스트 정리) |
| DreamTask | `abortController.abort()` + `rollbackConsolidationLock()` |

### 5.4 LocalAgent kill 클린업 상세

```typescript
// killAsyncAgent 핵심 로직
updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
  if (task.status !== 'running') return task
  task.abortController?.abort()       // async 루프 중단
  task.unregisterCleanup?.()          // cleanup 레지스트리 해제
  return {
    ...task,
    status: 'killed',
    endTime: Date.now(),
    evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
    abortController: undefined,        // 런타임 참조 제거
    unregisterCleanup: undefined,
    selectedAgent: undefined
  }
})
void evictTaskOutput(taskId)           // 디스크 출력 파일 GC
```

`retain: true`일 때 (`evictAfter` 미설정) → UI가 패널을 열고 있는 동안은 GC 지연.

---

## 6. 상태 표시 (pillLabel.ts)

### 6.1 getPillLabel 로직

```typescript
// src/tasks/pillLabel.ts
export function getPillLabel(tasks: BackgroundTaskState[]): string {
  const allSameType = tasks.every(t => t.type === tasks[0]!.type)

  if (allSameType) {
    switch (tasks[0]!.type) {
      case 'local_bash':
        // bash와 monitor를 분리 집계
        // e.g. "2 shells, 1 monitor"
      case 'in_process_teammate':
        // 팀 이름 기준으로 Set 집합 → "2 teams"
      case 'local_agent':
        // "1 local agent" / "N local agents"
      case 'remote_agent':
        // ultraplan일 때 특수 처리:
        // plan_ready    → "◆ ultraplan ready"
        // needs_input   → "◇ ultraplan needs your input"
        // default       → "◇ ultraplan"
        // 일반 remote   → "◇ 1 cloud session"
      case 'local_workflow':
        // "1 background workflow"
      case 'monitor_mcp':
        // "1 monitor"
      case 'dream':
        // "dreaming"
    }
  }

  return `${n} background ${n === 1 ? 'task' : 'tasks'}`  // 혼합 타입 폴백
}
```

### 6.2 CTA(Call-to-Action) 표시 조건

```typescript
export function pillNeedsCta(tasks: BackgroundTaskState[]): boolean {
  if (tasks.length !== 1) return false
  const t = tasks[0]!
  return (
    t.type === 'remote_agent' &&
    t.isUltraplan === true &&
    t.ultraplanPhase !== undefined  // 'needs_input' | 'plan_ready'
  )
}
// → "· ↓ to view" 딤 텍스트 표시 여부
```

### 6.3 상태별 표시 방식 요약

| 태스크/상태 | pill 텍스트 | 아이콘 | CTA |
|-----------|-----------|--------|-----|
| local_bash (bash) | "N shells" | 없음 | N |
| local_bash (monitor) | "N monitors" | 없음 | N |
| local_agent | "N local agents" | 없음 | N |
| remote_agent (일반) | "◇ N cloud sessions" | ◇ 열린 다이아 | N |
| remote_agent (ultraplan 실행 중) | "◇ ultraplan" | ◇ | N |
| remote_agent (needs_input) | "◇ ultraplan needs your input" | ◇ | Y |
| remote_agent (plan_ready) | "◆ ultraplan ready" | ◆ (채워진) | Y |
| in_process_teammate | "N teams" | 없음 | N |
| dream | "dreaming" | 없음 | N |
| 혼합 | "N background tasks" | 없음 | N |

---

## 7. 내 프로젝트에 적용할 패턴

### 7.1 태스크 상태 머신 설계

**핵심 원칙**: 상태 전환에 가드 조건을 항상 포함시키고, 불변 업데이트를 사용한다.

```typescript
// 권장 패턴: 상태 업데이트 헬퍼
function updateTaskState<T extends TaskStateBase>(
  taskId: string,
  setState: SetState,
  updater: (task: T) => T,
): void {
  setState(prev => {
    const task = prev.tasks[taskId] as T | undefined
    if (!task) return prev                    // 존재하지 않으면 no-op
    const updated = updater(task)
    if (updated === task) return prev         // 변경 없으면 참조 동일성 유지
    return { ...prev, tasks: { ...prev.tasks, [taskId]: updated } }
  })
}

// 사용 예시: 상태 전환 가드 패턴
updateTaskState<MyTaskState>(taskId, setState, task => {
  if (task.status !== 'running') return task  // 비-running 상태는 건드리지 않음
  return { ...task, status: 'completed', result, endTime: Date.now() }
})
```

**터미널 상태 보호**: `isTerminalTaskStatus()` 함수를 만들어 `completed | failed | killed` 상태에서의 잘못된 전환을 방지한다.

**중복 알림 방지**: `notified` 플래그를 원자적으로 확인하고 설정한다.
```typescript
// notified 원자적 flip 패턴
let shouldEnqueue = false
updateTaskState(taskId, setState, task => {
  if (task.notified) return task         // 이미 알림 전송됨
  shouldEnqueue = true
  return { ...task, notified: true }
})
if (shouldEnqueue) { sendNotification() }
```

### 7.2 병렬 실행 시 동시성 제어

**AbortController 계층화**: 부모-자식 abort 관계를 구성해 부모 종료 시 자식도 자동 종료.
```typescript
// 부모-자식 AbortController 패턴
const abortController = parentAbortController
  ? createChildAbortController(parentAbortController)
  : createAbortController()
```

**cleanup 레지스트리**: 전역 cleanup 레지스트리에 등록해 프로세스 종료 시 모든 태스크가 안전하게 정리되도록 보장.
```typescript
const unregisterCleanup = registerCleanup(async () => {
  killTask(taskId, setState)
})
taskState.unregisterCleanup = unregisterCleanup
// kill 시: task.unregisterCleanup?.()
```

**UI 캡 설정**: 인메모리 메시지 배열에 상한을 설정해 장시간 실행 태스크의 메모리 누수를 방지.
```typescript
const UI_MESSAGES_CAP = 50  // InProcessTeammateTask의 TEAMMATE_MESSAGES_UI_CAP 참조
function appendCapped<T>(prev: readonly T[] | undefined, item: T): T[] {
  if (!prev || prev.length === 0) return [item]
  if (prev.length >= UI_MESSAGES_CAP) {
    return [...prev.slice(-(UI_MESSAGES_CAP - 1)), item]
  }
  return [...prev, item]
}
```

### 7.3 에러 핸들링 패턴

**분류된 에러 코드**: 단순 문자열 메시지보다 `code` 필드로 에러 종류를 분리.
```typescript
class TaskError extends Error {
  constructor(
    message: string,
    public readonly code: 'not_found' | 'not_running' | 'unsupported_type',
  ) {
    super(message)
    this.name = 'TaskError'
  }
}
```

**비동기 사이드이펙트 분리**: 파일 I/O 같은 사이드이펙트는 상태 업데이트 후 별도로 `void` 처리.
```typescript
// 상태 업데이트 (동기)
updateTaskState(taskId, setState, task => ({ ...task, status: 'completed' }))
// 사이드이펙트 (비동기, fire-and-forget)
void evictTaskOutput(taskId)
```

**폴링 기반 원격 태스크**: 원격 태스크는 `completionCheckers` Map에 타입별 완료 판별 함수를 등록하는 플러그인 패턴을 사용. 핵심 폴링 루프에 비즈니스 로직이 침투하지 않는다.
```typescript
// 플러그인 등록
registerCompletionChecker('autofix-pr', async (metadata) => {
  const result = await checkPRMerged(metadata.prNumber)
  return result ? 'PR merged successfully' : null  // null = 계속 폴링
})
```

**GC 타이밍 제어**: `evictAfter` 타임스탬프로 태스크 완료 후 즉각 GC를 피하고 UI 확인 시간을 확보한다. `retain` 플래그로 사용자가 패널을 보는 동안 GC를 무제한 지연.
