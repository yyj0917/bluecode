# Claude Code Swarm 시스템 분석

## 1. Swarm의 핵심 개념

**한 문장 정의**: Swarm은 "리더(코디네이터)" 하나가 여러 "teammate(에이전트)"를 spawn하고, 각 teammate가 독립적으로 작업을 수행한 뒤 파일 기반 mailbox로 결과를 리더에게 전달하는 멀티-에이전트 협업 시스템이다.

### 코디네이터(01-coordinator.md)와의 관계

| 구분 | 코디네이터 (AgentTool/runAgent) | Swarm |
|------|--------------------------------|-------|
| 역할 | 단일 에이전트 실행 루프 | 다중 에이전트 오케스트레이션 |
| 통신 | 함수 호출 (동기/비동기 yield) | 파일 기반 mailbox (비동기 polling) |
| 격리 | 없음 (같은 컨텍스트) | AsyncLocalStorage 또는 별도 프로세스 |
| 생명주기 | 도구 호출 단위 | 세션 단위 (장기 실행) |

Swarm에서 리더는 일반 Claude Code 세션이고, teammate들은 각각 독립적인 Claude 인스턴스로 실행된다. 리더가 `TeamCreateTool` → `TeammateTool`을 통해 teammate를 spawn하면, swarm 인프라가 각 teammate의 실행 환경을 설정한다.

---

## 2. 전체 아키텍처

### 진입점과 실행 흐름

```
사용자 요청
    ↓
[리더 Claude 세션] (team-lead)
    ↓ TeamCreateTool (팀 생성, team.json 파일 작성)
    ↓ TeammateTool (teammate spawn 요청)
    ↓
[registry.ts - getTeammateExecutor()]
    ├─ isInProcessEnabled() == true  → InProcessBackend
    └─ isInProcessEnabled() == false → PaneBackendExecutor
                                        ├─ TmuxBackend
                                        └─ ITermBackend
    ↓
[각 Backend의 spawn()]
    ├─ In-process: spawnInProcessTeammate() → startInProcessTeammate() → runInProcessTeammate()
    └─ Pane: createTeammatePaneInSwarmView() → sendCommandToPane("claude --agent-id ...")
    ↓
[Teammate 실행]
    ↓ 작업 완료 후
[파일 기반 Mailbox] ← sendMessage() / writeToMailbox()
    ↓ polling (500ms 간격)
[리더 mailbox 수신]
```

### 에이전트 등록과 실행 흐름

**pane 기반 (tmux/iTerm2)**:
1. `TmuxBackend.createTeammatePaneInSwarmView()` → 새 tmux pane 생성
2. `PaneBackendExecutor.spawn()` → `claude --agent-id <id> --team-name <name>` 명령을 pane으로 전송
3. 별도 프로세스로 Claude가 시작됨 (완전 격리)
4. `TeammateSpawnConfig`의 초기 프롬프트는 mailbox에 기록

**in-process 기반**:
1. `spawnInProcessTeammate()` → `InProcessTeammateTaskState` 생성, AppState에 등록
2. `startInProcessTeammate()` → `runInProcessTeammate()` 호출 (fire-and-forget)
3. `runWithTeammateContext()` → AsyncLocalStorage에 teammate identity 주입
4. `runAgent()` 호출 (리더와 동일한 함수, 다른 컨텍스트)

---

## 3. 백엔드 시스템

### 백엔드 인터페이스 (공통 추상화 계층)

두 개의 독립적인 추상화가 존재한다:

**PaneBackend** (`types.ts`) - 터미널 창(pane) 관리:
```typescript
type PaneBackend = {
  isAvailable(): Promise<boolean>
  isRunningInside(): Promise<boolean>
  createTeammatePaneInSwarmView(name, color): Promise<CreatePaneResult>
  sendCommandToPane(paneId, command, useExternalSession?): Promise<void>
  setPaneBorderColor(paneId, color, ...): Promise<void>
  setPaneTitle(paneId, name, color, ...): Promise<void>
  killPane(paneId, ...): Promise<boolean>
  hidePane(paneId, ...): Promise<boolean>
  showPane(paneId, targetWindow, ...): Promise<boolean>
}
```

**TeammateExecutor** (`types.ts`) - 에이전트 생명주기 관리 (상위 추상화):
```typescript
type TeammateExecutor = {
  spawn(config: TeammateSpawnConfig): Promise<TeammateSpawnResult>
  sendMessage(agentId, message): Promise<void>
  terminate(agentId, reason?): Promise<boolean>  // 정상 종료 요청
  kill(agentId): Promise<boolean>                // 강제 종료
  isActive(agentId): Promise<boolean>
}
```

`PaneBackendExecutor`가 `PaneBackend`를 감싸서 `TeammateExecutor` 인터페이스를 구현한다.

### 백엔드 감지 우선순위 (`registry.ts - detectAndGetBackend()`)

```
환경 감지 순서:
1. TMUX 환경변수 있음? → TmuxBackend (native 모드)
2. iTerm2 환경이고 it2 CLI 사용 가능? → ITermBackend (native 모드)
3. iTerm2 환경이고 tmux 설치됨? → TmuxBackend (external 모드, it2 설치 권장)
4. tmux 설치됨? → TmuxBackend (external session 모드)
5. 아무것도 없음 → Error (설치 안내)

예외: 비대화형 세션(-p 모드) → 항상 InProcessBackend
예외: teammate-mode=in-process 설정 → 항상 InProcessBackend
예외: teammate-mode=tmux 설정 → 항상 PaneBackend
```

### TmuxBackend 상세

**내부(native) 모드** - 사용자가 이미 tmux 세션 안에 있을 때:
- 리더 pane 왼쪽 30%, teammate들 오른쪽 70% 레이아웃
- `split-window -h -l 70%` 으로 첫 teammate pane 생성
- 추가 teammate는 기존 teammate pane에서 split

**외부(external) 모드** - 일반 터미널에서 실행할 때:
- 별도 소켓(`claude-swarm-{PID}`)으로 독립 tmux 서버 생성
- `claude-swarm` 세션의 `swarm-view` 윈도우에 teammate들 tiled 배치
- 리더 창과 완전 분리

**pane 생성 시 경쟁 조건 방지**:
```typescript
// Promise 체이닝으로 구현된 mutex lock
let paneCreationLock: Promise<void> = Promise.resolve()

function acquirePaneCreationLock(): Promise<() => void> {
  let release: () => void
  const newLock = new Promise<void>(resolve => { release = resolve })
  const previousLock = paneCreationLock
  paneCreationLock = newLock
  return previousLock.then(() => release!)
}
```
여러 teammate가 동시에 spawn될 때 pane 생성은 순차적으로 처리된다.

### ITermBackend 상세

- `it2` CLI 도구를 통해 iTerm2 Python API 호출
- `ITERM_SESSION_ID` 환경변수에서 리더 세션 ID 추출
- 레이아웃: 리더 왼쪽, teammate들 오른쪽에 수직 스택
- 색상/타이틀 설정은 성능 문제로 생략 (it2 호출마다 Python 프로세스 spawn)
- hide/show pane 미지원 (`supportsHideShow = false`)
- 동일한 Promise-chaining mutex lock 패턴 사용

### InProcessBackend 상세

- 외부 도구 없이 항상 사용 가능 (`isAvailable() → true`)
- `AsyncLocalStorage`를 통해 같은 Node.js 프로세스 내에서 teammate 컨텍스트 격리
- `AbortController`로 개별 teammate 중단 제어
- 리더의 `AppState.tasks`에 `InProcessTeammateTaskState`로 등록되어 UI에 표시

---

## 4. 병렬 실행 메커니즘

### In-process: 동시 실행 방식

**핵심: `Promise` fire-and-forget + 이벤트 루프**

```typescript
// InProcessBackend.spawn() 내부
if (result.success && result.taskId && result.teammateContext && result.abortController) {
  // fire-and-forget: await 없이 백그라운드로 실행
  startInProcessTeammate({ ... })
}
```

`startInProcessTeammate()`는 `runInProcessTeammate()`를 호출하는데, 이것은 `async` 함수이며 `await` 없이 호출된다. 즉:
- **Worker threads가 아님**
- **별도 프로세스가 아님**
- Node.js의 **단일 이벤트 루프** 안에서 여러 `async` 함수가 협력적으로(cooperatively) 실행
- `await runAgent(...)` 가 API 응답을 기다리는 동안 다른 teammate의 코드가 실행됨

```
[이벤트 루프]
  ├─ teammate-A: runAgent() → API 요청 중... (await)
  │    └─ 이 시간에 B, C가 실행됨
  ├─ teammate-B: runAgent() → API 응답 처리 중
  └─ teammate-C: mailbox polling 중... (await sleep)
```

**동시성 제한**: 코드에 명시적인 동시성 제한(concurrency limit)이 없다. 이론상 teammate 수 = 동시 진행 중인 API 호출 수다. 실질적 제한은:
- Anthropic API의 rate limit
- `TeammateSpawnConfig`에서 설정하는 teammate 수 (설계 레벨)

### Pane 기반: 완전 독립 프로세스

tmux/iTerm2 백엔드에서 각 teammate는 별도 Claude 프로세스이므로 진정한 병렬 실행이다. OS가 프로세스 스케줄링을 담당한다.

---

## 5. 에이전트 간 데이터 전달

### 파일 기반 Mailbox (모든 백엔드 공통)

모든 teammate 간 통신은 파일 기반 mailbox를 통해 이루어진다.

```
~/.claude/teams/<team-name>/
    team.json                    # 팀 메타데이터 + 멤버 목록
    mailbox/
        team-lead/               # 리더의 받은편지함
            messages.json
        <teammate-name>/         # 각 teammate의 받은편지함
            messages.json
    tasks/                       # 공유 태스크 목록
        <task-id>.json
```

**메시지 구조**:
```typescript
type TeammateMessage = {
  text: string       // 메시지 본문
  from: string       // 발신자 agent name
  color?: string     // UI 색상
  timestamp?: string // ISO 타임스탬프
  summary?: string   // 5-10단어 미리보기
}
```

**특수 메시지 타입**:
- 일반 텍스트 → 새 프롬프트/지시사항
- `{"type": "shutdown_request", ...}` → 종료 요청
- `{"type": "permission_request", ...}` → 권한 승인 요청
- `{"type": "idle_notification", ...}` → 작업 완료 알림

### Polling 기반 수신

Teammate는 500ms 간격으로 자신의 mailbox를 polling한다:

```typescript
// inProcessRunner.ts - waitForNextPromptOrShutdown()
while (!abortController.signal.aborted) {
  // 1. AppState의 pendingUserMessages 확인 (in-process만)
  // 2. sleep(500ms)
  // 3. mailbox 파일 읽기
  //    - shutdown_request 우선 처리
  //    - team-lead 메시지 우선, 그 다음 FIFO 순서
  // 4. 공유 task list에서 미클레임 task 확인
}
```

### 데이터 변환/가공

리더→teammate 전달 시 XML 래핑:
```typescript
function formatAsTeammateMessage(from, content, color?, summary?): string {
  return `<teammate-message teammate_id="${from}" color="${color}" summary="${summary}">
${content}
</teammate-message>`
}
```
이 형식은 transcript 뷰어와 모델이 메시지를 구분할 수 있게 한다.

### 선행 에이전트 결과 → 후행 에이전트

```
teammate-A 완료
    ↓
SendMessageTool 호출 → writeToMailbox("team-lead", result)
    ↓
리더 mailbox polling → 결과 수신
    ↓
리더가 분석 후 teammate-B에게 지시
    ↓
writeToMailbox("teammate-B", instruction)
    ↓
teammate-B polling → 새 지시 수신 → 실행
```

직접적인 teammate간 통신도 가능하다 (`SendMessageTool`의 `to` 필드에 teammate 이름 지정).

---

## 6. 권한 동기화 메커니즘

In-process teammate의 권한 처리는 두 경로로 분기된다:

**경로 1 - Leader UI Bridge (주요 경로)**:
```
teammate가 'ask' 권한 필요
    ↓
getLeaderToolUseConfirmQueue() → React 상태 setter 조회
    ↓
setToolUseConfirmQueue([...queue, {tool, description, workerBadge}])
    ↓
리더 UI에 permission dialog 표시 (worker badge 포함)
    ↓
사용자 승인/거부 → callback resolve
```

**경로 2 - Mailbox Fallback**:
```
Leader UI Bridge 없음 (비대화형 세션 등)
    ↓
createPermissionRequest() → writeToMailbox("team-lead", request)
    ↓
500ms 간격으로 teammate mailbox polling
    ↓
리더가 응답 작성 → writeToMailbox(teammate, response)
    ↓
polling에서 permission_response 감지 → resolve
```

---

## 7. 내 프로젝트에 적용할 패턴

### 7.1 병렬 실행 엔진 설계

```typescript
// fire-and-forget + 결과 수집 패턴
class SwarmEngine {
  private agents: Map<string, AgentState> = new Map()

  async spawnAgent(config: AgentConfig): Promise<string> {
    const agentId = generateId(config.name)
    const abortController = new AbortController()
    
    // 상태 등록
    this.agents.set(agentId, {
      id: agentId,
      status: 'running',
      abortController,
      result: null
    })
    
    // fire-and-forget으로 실행 (await 없음)
    this.runAgentLoop(agentId, config, abortController).catch(err => {
      this.agents.get(agentId)!.status = 'failed'
      this.agents.get(agentId)!.error = err
    })
    
    return agentId
  }
  
  private async runAgentLoop(
    agentId: string,
    config: AgentConfig,
    abortController: AbortController
  ): Promise<void> {
    // 실제 작업 실행
    // 완료 시 상태 업데이트
    // 결과를 mailbox에 기록
  }
}
```

### 7.2 백엔드 추상화 인터페이스

```typescript
// 실행 환경을 추상화하는 공통 인터페이스
interface AgentExecutor {
  readonly type: 'in-process' | 'subprocess' | 'remote'
  isAvailable(): Promise<boolean>
  spawn(config: AgentConfig): Promise<SpawnResult>
  sendMessage(agentId: string, message: Message): Promise<void>
  terminate(agentId: string, reason?: string): Promise<boolean>
  kill(agentId: string): Promise<boolean>
  isActive(agentId: string): Promise<boolean>
}

// Registry 패턴으로 환경 자동 감지
class ExecutorRegistry {
  private cached: AgentExecutor | null = null
  
  async getExecutor(): Promise<AgentExecutor> {
    if (this.cached) return this.cached
    
    // 환경 감지 순서대로 시도
    const executors: AgentExecutor[] = [
      new InProcessExecutor(),   // 항상 사용 가능
      new SubprocessExecutor(),  // Node.js child_process
      new RemoteExecutor(),      // HTTP/gRPC
    ]
    
    for (const executor of executors) {
      if (await executor.isAvailable()) {
        this.cached = executor
        return executor
      }
    }
    
    throw new Error('No executor available')
  }
}
```

### 7.3 에러 격리 (한 에이전트 실패가 전체에 영향 안 주게)

Claude Code Swarm의 핵심 패턴:

**1. 독립적인 AbortController**:
```typescript
// 리더의 abort와 연결하지 않고 독립 생성
// → 리더가 중단돼도 teammate 계속 실행 가능
const abortController = new AbortController() // createAbortController()
// 주의: AbortController.link()나 signal inheritance 사용 안 함
```

**2. try-catch로 spawn 실패 격리**:
```typescript
async spawn(config): Promise<SpawnResult> {
  try {
    // 생성 시도
    return { success: true, agentId, ... }
  } catch (error) {
    // 실패해도 전체 중단 아님
    return { success: false, agentId, error: error.message }
  }
}
```

**3. 실행 루프의 에러 격리**:
```typescript
// 개별 에이전트 루프에서 발생한 에러는 해당 에이전트만 종료
this.runAgentLoop(agentId, config, ctrl).catch(err => {
  // 이 에러가 Promise rejection으로 전파되지 않음
  this.markAgentFailed(agentId, err)
})
```

**4. pane 생성 실패와 실행 분리**:
```typescript
// pane 생성 mutex는 순차적이지만
// 실제 에이전트 실행은 독립적
const releaseLock = await acquirePaneCreationLock()
try {
  const paneId = await createPane(...)
  releaseLock() // 즉시 lock 해제
  // 이후 실행은 비동기로 진행
} finally {
  releaseLock()
}
```

**5. 통신 실패 처리**:
```typescript
// mailbox read 실패 시 계속 polling
try {
  const messages = await readMailbox(agentName, teamName)
  // 처리
} catch (err) {
  logForDebugging(`poll error: ${err}`)
  // continue - 실패해도 다음 iteration으로
}
```

### 7.4 시스템 다이어그램

```
┌─────────────────────────────────────────────────────────┐
│                     SWARM SYSTEM                         │
│                                                          │
│  ┌──────────────┐          File-based Mailbox           │
│  │   LEADER     │◄──────────────────────────────────┐   │
│  │  (team-lead) │                                   │   │
│  │              │──spawn──►┌─────────────────────┐  │   │
│  │  ┌─────────┐ │          │ Backend Registry     │  │   │
│  │  │AppState │ │          │                      │  │   │
│  │  │.tasks[] │ │          │ ┌──────────────────┐ │  │   │
│  │  └─────────┘ │          │ │ InProcessBackend │ │  │   │
│  └──────────────┘          │ │  (AsyncLocal     │ │  │   │
│                            │ │   Storage)       │ │  │   │
│                            │ └──────────────────┘ │  │   │
│                            │ ┌──────────────────┐ │  │   │
│                            │ │ PaneBackendExec  │ │  │   │
│                            │ │  ┌────────────┐  │ │  │   │
│                            │ │  │TmuxBackend │  │ │  │   │
│                            │ │  └────────────┘  │ │  │   │
│                            │ │  ┌────────────┐  │ │  │   │
│                            │ │  │ITermBackend│  │ │  │   │
│                            │ │  └────────────┘  │ │  │   │
│                            │ └──────────────────┘ │  │   │
│                            └─────────┬────────────┘  │   │
│                                      │               │   │
│                          ┌───────────▼───────────┐   │   │
│                          │  Teammate Agents       │   │   │
│                          │  ┌───┐ ┌───┐ ┌───┐   │   │   │
│                          │  │ A │ │ B │ │ C │   │───┘   │
│                          │  └───┘ └───┘ └───┘   │       │
│                          │  (각자 독립 실행)      │       │
│                          └───────────────────────┘       │
└─────────────────────────────────────────────────────────┘

통신 흐름:
Leader → writeToMailbox(teammate) → Teammate polling (500ms)
Teammate → writeToMailbox(team-lead) → Leader polling
Teammate → writeToMailbox(teammate-B) → 직접 P2P 통신도 가능
```

### 7.5 In-process 에이전트 생명주기 (의사코드)

```
[spawn 요청]
    │
    ▼
spawnInProcessTeammate()
    ├─ agentId = formatAgentId(name, teamName)
    ├─ abortController = new AbortController()  ← 독립적!
    ├─ teammateContext = createTeammateContext() ← AsyncLocalStorage용
    ├─ taskState = { status: 'running', ... }
    ├─ registerTask(taskState, setAppState)      ← UI에 등록
    └─ return { agentId, taskId, abortController, teammateContext }

[실행 시작 - fire-and-forget]
startInProcessTeammate()
    └─ runInProcessTeammate() (async, await 없이 호출됨)
            │
            ├─ runWithTeammateContext(teammateContext, async () => {
            │      runWithAgentContext(agentCtx, async () => {
            │          // 메인 루프
            │          while (!aborted && !shouldExit) {
            │              for await (msg of runAgent(...)) {
            │                  // API 응답 처리
            │                  // AppState 업데이트
            │              }
            │              // 완료 → idle 상태
            │              waitResult = await waitForNextPromptOrShutdown()
            │              // 새 메시지 → 다음 반복
            │              // shutdown → exit
            │              // aborted → exit
            │          }
            │      })
            │  })
            │
            └─ 완료 시 cleanup:
                ├─ sendIdleNotification(leader mailbox)
                ├─ updateTaskState('completed')
                └─ unregisterPerfettoAgent()
```

---

## 8. 핵심 파일 요약

| 파일 | 역할 |
|------|------|
| `backends/types.ts` | `PaneBackend`, `TeammateExecutor` 인터페이스 정의 |
| `backends/registry.ts` | 환경 감지 + 백엔드 캐싱 + `getTeammateExecutor()` |
| `backends/detection.ts` | tmux/iTerm2 환경 감지 (환경변수 기반) |
| `backends/TmuxBackend.ts` | tmux pane 관리 구현 |
| `backends/ITermBackend.ts` | iTerm2 split pane 관리 구현 |
| `backends/InProcessBackend.ts` | 동일 프로세스 내 teammate 관리 |
| `backends/PaneBackendExecutor.ts` | `PaneBackend` → `TeammateExecutor` 어댑터 |
| `spawnInProcess.ts` | In-process teammate 등록/kill 로직 |
| `inProcessRunner.ts` | 메인 teammate 실행 루프 + mailbox polling |
| `spawnUtils.ts` | CLI 플래그/환경변수 전달 빌더 |
| `teamHelpers.ts` | 팀 파일(team.json) CRUD |
| `permissionSync.ts` | worker↔leader 권한 요청/응답 프로토콜 |
| `leaderPermissionBridge.ts` | React UI와 non-React 코드 연결 |
| `constants.ts` | 세션 이름, 소켓 이름, 환경변수 이름 상수 |
| `reconnection.ts` | 세션 재개 시 팀 컨텍스트 복원 |
