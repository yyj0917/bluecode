# Plan: Mailbox + TaskRunner 구현

**Status**: 🟡 In Progress
**Created**: 2026-04-02
**Updated**: 2026-04-02
**Phase**: 2 — Swarm Engine
**선행 의존**: phase2-core-types.md (완료)

## Goal

Swarm 엔진의 두 핵심 런타임 모듈을 구현한다:
- **Mailbox**: 에이전트 간 In-Memory 비동기 메시지 큐 (폴링 + 푸시 구독)
- **TaskRunner**: 태스크 상태 머신 + 에이전트 실행 + Mailbox 결과 전송 + 타임아웃을 통합한 단일 실행기

## Requirements

- Mailbox는 유니캐스트, 브로드캐스트(`*`), push 기반 subscribe를 지원
- TaskRunner는 `AgentHandler.execute()` 호출, 상태 전환 가드, 타임아웃, Mailbox 알림을 하나로 통합
- 한 에이전트의 실패가 전체 시스템에 전파되지 않음 (에러 격리)
- 토큰 사용량을 Task 레벨에 기록

## Architecture Impact

- **Layers affected**: Core (packages/core/src/swarm/)
- **파일 변경**: mailbox.ts (확장), task-runner.ts (확장), agent-runner.ts (삭제 — TaskRunner에 흡수)
- **Breaking changes**: AgentRunner를 사용하는 coordinator.ts 업데이트 필요

## 현재 상태 vs 목표 Gap 분석

| 기능 | 현재 코드 | 목표 |
|------|-----------|------|
| send / receive / peek / register / broadcast | mailbox.ts ✅ | 유지 |
| **subscribe(agentId, callback)** | ❌ 없음 | Mailbox에 추가 |
| Task 생성 + 상태 전환 가드 | task-runner.ts ✅ | 유지 |
| 에이전트 실행 + 결과 수집 | agent-runner.ts (별도 클래스) | TaskRunner에 통합 |
| **Mailbox에 task_result 전송** | ❌ 없음 | TaskRunner.runAgent()에 추가 |
| **타임아웃 처리** | ❌ 없음 | TaskRunner.runAgent()에 추가 |
| **AbortSignal 전달** | ❌ 없음 | AgentContext.signal에 연결 |
| **killed 상태 전환** | types.ts에 정의만 | TaskRunner.kill()에 구현 |

---

## 1. packages/core/src/swarm/mailbox.ts

### 1.1 분석 근거

- **03-swarm.md §5**: 파일 기반 Mailbox를 500ms 폴링으로 수신. BlueCode는 단일 프로세스이므로 In-Memory로 대체.
- **03-swarm.md §7.3**: subscribe 콜백 예외는 catch 후 로깅 — 한 리스너 실패가 다른 리스너를 깨지 않는 에러 격리 패턴.
- **03-swarm.md §5 "특수 메시지 타입"**: shutdown_request 등은 payload 내부에서 type으로 구분 — Mailbox 레이어는 라우팅만 담당.

### 1.2 클래스 시그니처

```typescript
import type { SwarmMessage } from './types.js';

export type MailboxListener = (message: SwarmMessage) => void;
export type Unsubscribe = () => void;

export class Mailbox {
  // ── 기존 메서드 (유지) ──
  send(message: SwarmMessage): void;
  receive(agentId: string): SwarmMessage[];
  peek(agentId: string): readonly SwarmMessage[];
  register(agentId: string): void;
  clear(): void;

  // ── 새 메서드 ──
  subscribe(agentId: string, listener: MailboxListener): Unsubscribe;
}
```

### 1.3 subscribe 핵심 로직

```
내부 상태:
  queues: Map<string, SwarmMessage[]>        // 기존
  listeners: Map<string, Set<MailboxListener>>  // 신규

subscribe(agentId, listener):
  listeners.get(agentId) 또는 new Set 생성
  set.add(listener)
  return () => set.delete(listener)

send(message) 변경:
  기존: queue에 push만
  변경: queue에 push + notifyListeners(target, message)

notifyListeners(agentId, message):
  for listener of listeners.get(agentId):
    try:
      listener(message)
    catch (err):
      // 03-swarm.md 에러 격리 패턴: 로깅만, 전파 안 함
      console.error(`Mailbox listener error for ${agentId}:`, err)

브로드캐스트 (`to === '*'`) 시:
  기존과 동일하게 각 큐에 push
  + 각 agentId에 대해 notifyListeners 호출
```

### 1.4 에러 케이스

| 케이스 | 처리 방법 | 근거 |
|--------|-----------|------|
| subscribe 콜백이 throw | catch + 로깅, 다른 리스너는 계속 실행 | 03-swarm §7.3 에러 격리 |
| 미등록 agentId에 send | 암묵적으로 큐 생성 후 push (기존 동작 유지) | 03-swarm: 파일 mailbox도 디렉토리 없으면 생성 |
| receive 후 subscribe 콜백 중복 | receive는 큐를 비움, subscribe는 새 메시지 도착 시만 호출 — 중복 없음 | — |
| 같은 listener를 2번 subscribe | Set이므로 자연스럽게 중복 제거 | — |
| Unsubscribe 후 send | listener가 Set에서 제거되어 호출 안 됨 | — |

### 1.5 설계 결정

| 결정 | 이유 |
|------|------|
| listener를 동기(sync)로 호출 | 단일 이벤트 루프에서 async listener는 에러 추적이 어려움. 비동기 작업은 listener 내부에서 처리 |
| 브로드캐스트 시 메시지 참조 공유 (복사 안 함) | SwarmMessage는 불변 데이터로 취급. 성능 우선 |
| listeners를 queues와 별도 Map으로 분리 | register() 없이도 subscribe 가능하게 (큐 없이 알림만 받는 옵저버 패턴) |

---

## 2. packages/core/src/swarm/task-runner.ts

### 2.1 분석 근거

- **02-task-system.md §3.3**: `updateTaskState()` 가드 패턴 — 모든 상태 변경에 가드 조건 확인 후 불변 업데이트.
- **02-task-system.md §3.4**: `completeAgentTask()` / `failAgentTask()` — 에이전트 완료/실패 후 `enqueueAgentNotification()`으로 결과를 코디네이터에게 XML 알림 → BlueCode에서는 Mailbox `task_result` 메시지로 대체.
- **02-task-system.md §5**: `stopTask()` — `abortController.abort()` + 상태 `killed` 전환 + cleanup.
- **02-task-system.md §7.2**: AbortController 계층화 패턴.
- **03-swarm.md §4**: fire-and-forget 실행 + `.catch()` 에러 격리.
- **agents/types.ts**: `AgentContext.signal?: AbortSignal` — 에이전트에 취소 시그널 전달 가능.

### 2.2 현재 구조 → 통합 설계

현재 `TaskRunner`(상태 레지스트리)와 `AgentRunner`(실행)가 분리되어 있다. 통합 이유:

1. **Mailbox 알림**: 실행 완료 후 Mailbox에 `task_result`를 보내려면 실행자가 Mailbox 참조를 가져야 함
2. **타임아웃**: 실행과 타이머가 같은 스코프에 있어야 `Promise.race`로 처리 가능
3. **AbortController**: 태스크 생성 시 만들고 → execute에 전달 → kill 시 abort

현재 `AgentRunner`의 `run()` 메서드는 `TaskRunner.runAgent()`로 흡수한다.

### 2.3 클래스 시그니처

```typescript
import { nanoid } from 'nanoid';
import type { Task, TaskStatus, SwarmMessage, TaskTokenUsage } from './types.js';
import type { AgentHandler, AgentResult } from '../agents/types.js';
import type { Mailbox } from './mailbox.js';

export interface RunAgentOptions {
  workflowRunId?: string;
  /** 실행 타임아웃 (ms). 미설정 시 타임아웃 없음 */
  timeoutMs?: number;
  /** 완료/실패 시 Mailbox에 task_result를 보낼 대상 */
  notifyTo?: string;
  /** correlationId (요청-응답 쌍 추적) */
  correlationId?: string;
}

export class TaskRunner {
  constructor(mailbox?: Mailbox);

  // ── Task 레지스트리 (기존 유지) ──
  create(agentId: string, description: string, input: unknown, workflowRunId?: string): Task;
  transition(id: string, status: TaskStatus, patch?: Partial<Pick<Task, 'output' | 'error' | 'tokenUsage'>>): Task;
  get(id: string): Task | undefined;
  getAll(): ReadonlyMap<string, Task>;

  // ── 신규 메서드 ──
  /** 에이전트 실행 + 상태 전환 + Mailbox 알림 + 타임아웃을 통합한 단일 진입점 */
  runAgent(handler: AgentHandler, input: unknown, options?: RunAgentOptions): Promise<Task>;
  /** 외부 강제 종료 — running → killed + AbortController.abort() */
  kill(taskId: string): Task;
}
```

### 2.4 runAgent 핵심 로직

```
runAgent(handler, input, options):
  // 1. Task 생성 + AbortController 준비
  task = create(handler.definition.agentId, handler.definition.description, input, options.workflowRunId)
  abortController = new AbortController()
  abortControllers.set(task.id, abortController)
  transition(task.id, 'running')

  // 2. 실행 — 타임아웃과 race
  agentPromise = handler.execute(input, {
    workflowRunId: options.workflowRunId,
    signal: abortController.signal,
    previousResults: undefined,  // Coordinator가 주입 (향후)
  })

  try:
    if options.timeoutMs:
      result = await Promise.race([
        agentPromise,
        timeoutPromise(options.timeoutMs, abortController),
      ])
    else:
      result = await agentPromise
  catch (err):
    if err is TimeoutError:
      abortController.abort()
      finalTask = transition(task.id, 'failed', { error: `Timeout after ${options.timeoutMs}ms` })
    else:
      finalTask = transition(task.id, 'failed', { error: err.message })
    postTaskResult(finalTask, options)
    cleanup(task.id)
    return finalTask

  // 3. 결과 처리
  if result.status === 'failed':
    finalTask = transition(task.id, 'failed', {
      output: result.output,
      error: result.error,
      tokenUsage: result.tokenUsage,
    })
  else:
    finalTask = transition(task.id, 'completed', {
      output: result.output,
      tokenUsage: result.tokenUsage,
    })

  // 4. Mailbox 알림
  postTaskResult(finalTask, options)

  // 5. cleanup
  cleanup(task.id)
  return finalTask
```

### 2.5 kill 핵심 로직

```
kill(taskId):
  // 02-task-system.md §5.4: abortController.abort() + status: 'killed'
  abortController = abortControllers.get(taskId)
  if abortController:
    abortController.abort()
  task = transition(taskId, 'killed')
  cleanup(taskId)
  return task
```

### 2.6 postTaskResult (Mailbox 알림)

```
postTaskResult(task, options):
  if !this.mailbox: return
  if !options.notifyTo: return

  message: SwarmMessage = {
    id: nanoid(),
    from: task.agentId,
    to: options.notifyTo,
    type: 'task_result',
    payload: {
      taskId: task.id,
      status: task.status,
      output: task.output,
      error: task.error,
      tokenUsage: task.tokenUsage,
    },
    correlationId: options.correlationId,
    timestamp: Date.now(),
  }
  this.mailbox.send(message)
```

근거: 02-task-system.md §3.4 `enqueueAgentNotification()`이 XML로 결과를 전달하는 패턴을 Mailbox `task_result` 메시지로 치환.

### 2.7 timeoutPromise 헬퍼

```
function timeoutPromise(ms, abortController):
  return new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(ms)), ms)
    // abort 시 타이머 정리
    abortController.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  })
```

### 2.8 내부 상태

```
private readonly tasks: Map<string, Task>                     // 기존
private readonly abortControllers: Map<string, AbortController>  // 신규
private readonly mailbox?: Mailbox                              // 신규 (생성자 주입)

cleanup(taskId):
  abortControllers.delete(taskId)
```

### 2.9 에러 케이스

| 케이스 | 처리 방법 | 근거 |
|--------|-----------|------|
| handler.execute() throw | catch → `failed` + error 메시지 기록 | 03-swarm §7.3 |
| 타임아웃 | `TimeoutError` → `failed` + abort signal + Mailbox 알림 | 자체 설계 |
| kill 호출 시 이미 터미널 상태 | `transition()` 가드가 throw | 02-task-system §3.3 |
| kill 호출 시 pending 상태 (아직 실행 전) | `pending → killed` 허용 | 02-task-system §1.3 |
| Mailbox.send() 실패 | Task 상태는 이미 terminal — 로깅만, 실패 전파 안 함 | 03-swarm §7.3 |
| Mailbox 미주입 (생성자에서 undefined) | postTaskResult가 no-op — standalone 모드 | 자체 설계 |
| AbortController가 없는 taskId에 kill | abort 없이 상태만 killed로 전환 | 방어적 처리 |

---

## 3. 상태 전환 다이어그램

```mermaid
stateDiagram-v2
  [*] --> pending: TaskRunner.create()

  pending --> running: TaskRunner.runAgent() 내부
  pending --> killed: TaskRunner.kill()

  running --> completed: AgentResult.status === completed
  running --> failed: AgentResult.status === failed
  running --> failed: handler.execute() throw
  running --> failed: TimeoutError
  running --> killed: TaskRunner.kill()

  completed --> [*]
  failed --> [*]
  killed --> [*]

  note right of completed: 터미널 상태
  note right of failed: 터미널 상태
  note right of killed: 터미널 상태
```

**전환 규칙:**
- 터미널 상태(`completed | failed | killed`)에서 다른 상태로의 전환은 `isTerminalTaskStatus()` 가드가 차단
- `pending → running` 은 `runAgent()` 내부에서만 발생 (외부에서 직접 transition 호출 가능하지만 비권장)
- `killed`는 `pending` 또는 `running` 어느 상태에서든 전환 가능

---

## 4. agent-runner.ts 처리

`AgentRunner` 클래스는 `TaskRunner.runAgent()`로 완전히 흡수된다:

| AgentRunner 메서드 | TaskRunner 대응 |
|-------------------|-----------------|
| `run(handler, input, workflowRunId)` | `runAgent(handler, input, { workflowRunId })` |
| (없음) | `+ timeoutMs, notifyTo, correlationId` 옵션 |
| (없음) | `+ kill(taskId)` |
| (없음) | `+ AbortSignal → AgentContext` |
| (없음) | `+ Mailbox postTaskResult` |

**마이그레이션:**
1. `agent-runner.ts` 파일 삭제
2. `coordinator.ts`에서 `AgentRunner` 제거, `TaskRunner`만 사용
3. `swarm/index.ts`에서 `agent-runner.js` export 제거

---

## 5. Coordinator 변경

```typescript
// 변경 전
export class Coordinator {
  readonly mailbox: Mailbox;
  readonly taskRunner: TaskRunner;
  readonly agentRunner: AgentRunner;  // 삭제 대상

  constructor() {
    this.mailbox = new Mailbox();
    this.taskRunner = new TaskRunner();
    this.agentRunner = new AgentRunner(this.taskRunner);  // 삭제 대상
  }
}

// 변경 후
export class Coordinator {
  readonly mailbox: Mailbox;
  readonly taskRunner: TaskRunner;

  constructor() {
    this.mailbox = new Mailbox();
    this.taskRunner = new TaskRunner(this.mailbox);  // Mailbox 주입
  }
}
```

---

## 6. 데이터 흐름 다이어그램

```
Coordinator.taskRunner.runAgent(handler, input, { notifyTo: 'coordinator' })
    │
    ├─ 1. TaskRunner.create() → Task { status: 'pending' }
    ├─ 2. new AbortController() → abortControllers.set(taskId, ac)
    ├─ 3. TaskRunner.transition(taskId, 'running')
    │
    ├─ 4. handler.execute(input, { signal: ac.signal })
    │      │
    │      ├─ Promise.race([execute, timeout])
    │      │
    │      ├─ 성공: AgentResult { status: 'completed', output, tokenUsage }
    │      │    └─ transition(taskId, 'completed', { output, tokenUsage })
    │      │
    │      ├─ 실패: AgentResult { status: 'failed', error }
    │      │    └─ transition(taskId, 'failed', { error, tokenUsage })
    │      │
    │      ├─ 예외: Error thrown
    │      │    └─ transition(taskId, 'failed', { error: err.message })
    │      │
    │      └─ 타임아웃: TimeoutError
    │           ├─ abortController.abort()
    │           └─ transition(taskId, 'failed', { error: 'Timeout' })
    │
    ├─ 5. postTaskResult() → Mailbox.send({
    │        from: agentId,
    │        to: 'coordinator',
    │        type: 'task_result',
    │        payload: { taskId, status, output, tokenUsage }
    │      })
    │
    │      Coordinator가 Mailbox.subscribe('coordinator', callback)로 수신
    │      → 다음 에이전트에게 결과 전달 (Synthesis 원칙)
    │
    └─ 6. cleanup: abortControllers.delete(taskId)
```

---

## 7. Implementation Steps

1. `mailbox.ts`에 `listeners` Map + `subscribe()` + `notifyListeners()` 추가. `send()`에 notify 호출 삽입
2. `task-runner.ts`에 `abortControllers` Map + `runAgent()` + `kill()` + `postTaskResult()` + `timeoutPromise()` 추가
3. `agent-runner.ts` 삭제
4. `coordinator.ts` 업데이트: `AgentRunner` 제거, `TaskRunner(this.mailbox)` 생성자 변경
5. `swarm/index.ts`에서 `agent-runner.js` export 제거
6. `pnpm typecheck && pnpm build && pnpm test` 통과 확인

## 8. Test Strategy

### Mailbox 테스트

- `subscribe` 후 `send` → listener가 메시지를 수신하는지
- 브로드캐스트 `to: '*'` → 모든 등록된 agentId의 listener가 호출되는지
- `unsubscribe()` 후 `send` → listener가 호출되지 않는지
- listener가 throw → 다른 listener는 정상 호출되는지 (에러 격리)
- `receive()`로 큐를 비운 후 다시 `send` → listener는 새 메시지만 수신하는지

### TaskRunner 테스트

- `runAgent()` 성공 → Task.status === 'completed', tokenUsage 기록됨
- `runAgent()` 실패 (execute throw) → Task.status === 'failed', error 기록됨
- `runAgent()` 타임아웃 → Task.status === 'failed', error에 'Timeout' 포함
- `kill()` → Task.status === 'killed', AbortSignal.aborted === true
- Mailbox 주입 + `notifyTo` 설정 → completed/failed 시 Mailbox에 `task_result` 전송됨
- Mailbox 미주입 → postTaskResult가 no-op
- 터미널 상태에서 `kill()` → throw
- `runAgent()` 타임아웃 시 AbortSignal이 handler에 전달되는지

## 9. Open Questions

- (없음)

## 10. Decision Log

| Date | Decision | Reasoning |
|------|----------|-----------|
| 2026-04-02 | AgentRunner를 TaskRunner에 흡수 | Mailbox·타임아웃·AbortController가 모두 실행 컨텍스트와 결합되어야 하므로 단일 클래스가 SRP 위반 없이 더 응집도 높음 |
| 2026-04-02 | Mailbox를 TaskRunner 생성자 주입 (optional) | standalone 모드(Mailbox 없이 테스트)와 통합 모드(Coordinator에서 주입) 양쪽 지원 |
| 2026-04-02 | subscribe listener를 동기로 호출 | 단일 이벤트 루프에서 async listener는 에러 추적이 어렵고, fire-and-forget은 listener 내부 책임 |
| 2026-04-02 | timeoutMs를 RunAgentOptions에 배치 (워크플로우 레벨이 아닌 태스크 레벨) | 에이전트별로 다른 타임아웃이 필요 (diff-analyzer는 빠르게, code-reviewer는 길게) |
| 2026-04-02 | kill()이 pending → killed도 허용 | 워크플로우 전체 취소 시 아직 시작되지 않은 태스크도 정리 가능해야 함 |
