# Claude Code Coordinator & Agent 시스템 분석

분석 대상: `coordinatorMode.ts`, `AgentTool/`, `SendMessageTool/`

---

## 1. 코디네이터의 핵심 역할

### 한 문장 요약

`coordinatorMode.ts`는 Claude Code가 **오케스트레이터 모드**로 실행될 때 시스템 프롬프트와 컨텍스트를 주입하여, 단일 에이전트가 아닌 여러 워커를 지휘하는 "코디네이터"로 동작하게 만드는 설정 레이어다.

### 코디네이터가 서브에이전트에게 작업을 분배하는 기준/로직

코디네이터는 규칙 기반이 아니라 **LLM 판단 + 명시적 지침**으로 분배한다. 시스템 프롬프트에 다음 원칙을 주입하고, 모델이 스스로 판단하게 위임한다.

**병렬 vs 직렬 판단 기준 (시스템 프롬프트에 명문화):**

| 작업 종류 | 처리 방식 |
|-----------|-----------|
| 읽기 전용 (탐색, 조사) | 병렬 자유롭게 실행 |
| 쓰기 작업 (구현) | 같은 파일셋에 대해 한 번에 하나 |
| 검증 | 구현과 다른 파일 영역이면 병렬 가능 |

**4단계 워크플로:**

```
Research (Workers, 병렬) → Synthesis (Coordinator) → Implementation (Workers) → Verification (Workers)
```

가장 중요한 원칙은 "Synthesis"다. 워커의 리서치 결과를 받으면 코디네이터 자신이 이해하고 구체적인 스펙(파일 경로, 라인 번호, 정확히 무엇을 바꿀지)을 직접 작성한 후에만 다음 워커에게 전달한다. "based on your findings" 같은 표현은 명시적으로 금지된 안티패턴이다.

---

## 2. 데이터 흐름

### 전체 흐름

```
사용자 입력
    ↓
QueryEngine (coordinatorMode 확인)
    ↓ isCoordinatorMode() = true
getCoordinatorSystemPrompt() 주입
getCoordinatorUserContext() 주입 (워커가 쓸 수 있는 도구 목록 등)
    ↓
Coordinator LLM 턴 실행
    ↓
AgentTool.call() — 워커 스폰
    ↓
runAgent() — 서브에이전트 독립 실행
    ↓ (비동기, 백그라운드)
<task-notification> XML → user-role 메시지로 코디네이터에게 도착
    ↓
코디네이터: 결과 합성 → SendMessageTool (기존 워커 계속) or AgentTool (새 워커 스폰)
    ↓
최종 결과 사용자에게 전달
```

### 각 단계의 데이터 형태

**AgentTool 입력 (코디네이터 → 워커 스폰):**

```typescript
type AgentToolInput = {
  description: string;        // 3-5단어 작업 설명
  prompt: string;             // 워커가 실행할 전체 자급자족 프롬프트
  subagent_type?: string;     // 에이전트 타입 (general-purpose, Plan, Explore 등)
  model?: 'sonnet' | 'opus' | 'haiku';
  run_in_background?: boolean;
  name?: string;              // 팀 모드에서 어드레싱용 이름
  isolation?: 'worktree' | 'remote';
  cwd?: string;
}
```

**AgentTool 출력 (동기/비동기 분기):**

```typescript
// 동기 완료
{ status: 'completed', result: string, prompt: string }

// 비동기 (백그라운드)
{ status: 'async_launched', agentId: string, description: string, outputFile: string }
```

**task-notification (워커 → 코디네이터, user-role 메시지로 전달):**

```xml
<task-notification>
  <task-id>{agentId}</task-id>
  <status>completed|failed|killed</status>
  <summary>인간이 읽을 수 있는 상태 요약</summary>
  <result>에이전트의 최종 텍스트 응답</result>
  <usage>
    <total_tokens>N</total_tokens>
    <tool_uses>N</tool_uses>
    <duration_ms>N</duration_ms>
  </usage>
</task-notification>
```

**SendMessageTool 입력 (코디네이터 → 기존 워커 계속):**

```typescript
{ to: string, message: string | StructuredMessage, summary?: string }
```

---

## 3. AgentTool 분석

### 서브에이전트를 "도구"로 실행하는 구조

AgentTool은 Claude Code의 일반 도구(Read, Write, Bash 등)와 동일한 인터페이스(`buildTool()`)로 등록된다. 즉, LLM이 다른 도구를 호출하듯 에이전트를 호출하고, 결과를 tool_result로 받는다.

내부적으로는 `runAgent()`를 호출하는데, 이 함수는 **독립적인 LLM 루프**(`query()`)를 새로 시작한다. 부모 에이전트와 컨텍스트를 공유하지 않고, 완전히 분리된 메시지 히스토리를 갖는다.

```
AgentTool.call()
  → runAgent() [AsyncGenerator<Message>]
    → 독립적인 query() 루프 (별도 agentId, 별도 transcript)
      → 워커가 자신의 도구들을 사용하며 작업 완료
    → enqueueAgentNotification() → task-notification XML 생성
    → 코디네이터에게 user-role 메시지로 전달
```

### 에이전트에게 넘기는 컨텍스트

`runAgent()`가 서브에이전트를 초기화할 때 구성하는 컨텍스트:

1. **시스템 프롬프트**: `agentDefinition.getSystemPrompt()` — 에이전트 타입별로 다름
2. **환경 정보**: `enhanceSystemPromptWithEnvDetails()` — 현재 디렉토리, OS, 날짜 등
3. **도구 풀**: `resolveAgentTools()` — 에이전트 정의의 `tools`/`disallowedTools`로 필터링
4. **MCP 서버**: 부모 클라이언트 + 에이전트 정의의 `mcpServers` (frontmatter로 추가 가능)
5. **격리 컨텍스트**: worktree 경로, cwd 오버라이드
6. **초기 프롬프트**: `prompt` 파라미터 → `createUserMessage()`로 변환
7. **파일 상태 캐시**: 부모의 캐시를 클론하여 일관된 파일 뷰 제공

**주목할 점:** 워커는 부모의 대화 히스토리를 볼 수 없다. 프롬프트가 자급자족해야 하는 이유다.

### built-in/ 폴더의 내장 에이전트 목록과 각각의 역할

| 에이전트 타입 | 파일 | 역할 | 모델 | 특징 |
|---|---|---|---|---|
| `general-purpose` | `generalPurposeAgent.ts` | 코드 탐색, 복잡한 조사, 멀티스텝 리서치 | 기본값 (상속) | 모든 도구 사용 가능(`tools: ['*']`) |
| `Explore` | `exploreAgent.ts` | 파일 패턴 탐색, 코드 키워드 검색에 특화된 빠른 에이전트 | haiku (속도 우선) | 읽기 전용, CLAUDE.md 생략, 병렬 도구 호출 강조 |
| `Plan` | `planAgent.ts` | 구현 계획 설계, 아키텍처 분석 | inherit | 읽기 전용 강제, 편집 도구 완전 차단, CLAUDE.md 생략 |
| `verification` | `verificationAgent.ts` | 구현 결과 검증 (PASS/FAIL/PARTIAL 판정) | inherit | 읽기 전용 + 임시 테스트 스크립트(/tmp)만 허용, 적대적 프로빙 강조 |
| `claude-code-guide` | `claudeCodeGuideAgent.ts` | Claude Code/SDK/API 사용법 안내 | haiku | 웹 문서 페치, 프로젝트 설정 컨텍스트 주입 |

**에이전트 정의 타입:**

```typescript
type AgentDefinition = {
  agentType: string;
  whenToUse: string;           // LLM이 이 에이전트를 언제 쓸지 판단하는 설명
  tools?: string[];            // allowlist
  disallowedTools?: string[];  // denylist
  model?: ModelAlias | 'inherit';
  source: 'built-in' | 'user' | 'plugin' | 'policySettings';
  getSystemPrompt: (ctx?) => string;
  omitClaudeMd?: boolean;
  background?: boolean;        // 백그라운드 실행 권장
  color?: string;              // UI 색상
}
```

### 에이전트 실패 시 처리 방법

코디네이터 시스템 프롬프트에 명시된 처리 전략:

1. **같은 워커 계속하기 (SendMessageTool)**: 워커가 실패를 보고하면 에러 컨텍스트를 갖고 있는 그 워커에게 수정 지시를 보낸다. 워커가 에러를 알고 있어 더 효율적이다.
2. **다른 접근법 시도**: 같은 워커로 수정 시도가 실패하면 다른 방법을 시도.
3. **사용자에게 보고**: 반복 실패 시 에스컬레이션.

기술 레벨에서는 `task-notification`의 `status: 'failed'`로 감지하고, `summary` 필드에 에러 내용이 담긴다. `failAsyncAgent()`가 호출되어 태스크 상태를 업데이트하고 알림을 큐에 넣는다.

---

## 4. 에이전트 간 통신

### SendMessageTool의 메시지 포맷

**일반 텍스트 메시지:**

```typescript
{ to: "agent-id 또는 이름", message: "텍스트", summary: "5-10단어 UI 미리보기" }
```

**구조화 메시지 (discriminated union):**

```typescript
// 셧다운 요청
{ to: "worker", message: { type: 'shutdown_request', reason?: string } }

// 셧다운 응답 (항상 team-lead에게)
{ to: "team-lead", message: { type: 'shutdown_response', request_id: string, approve: boolean } }

// 플랜 승인/거절 응답
{ to: "worker", message: { type: 'plan_approval_response', request_id: string, approve: boolean, feedback?: string } }
```

### 메시지 라우팅 방식

**파일 기반 메일박스 (비동기 큐):**

에이전트 간 통신의 핵심은 `writeToMailbox()`다. 수신자 이름으로 파일 시스템의 메일박스에 메시지를 쓰고, 수신 에이전트가 폴링 방식으로 읽어간다.

```
SendMessageTool.call()
  → 우선순위 결정:
    1. bridge: scheme → postInterClaudeMessage (원격 세션, HTTPS 경유)
    2. uds: scheme → sendToUdsSocket (로컬 Unix Domain Socket)
    3. 등록된 agentId/이름 → queuePendingMessage (인메모리 큐) 또는 resumeAgentBackground (중단된 에이전트 재개)
    4. 팀 broadcast (*) → handleBroadcast (모든 팀원에게 writeToMailbox)
    5. 일반 이름 → handleMessage → writeToMailbox (파일 기반)
```

**in-process 에이전트의 경우 메모리 큐:** 에이전트가 실행 중이면 `queuePendingMessage()`로 인메모리 큐에 넣고, 에이전트의 다음 도구 라운드에서 처리된다.

**중단된 에이전트 자동 재개:** SendMessage 대상 에이전트가 중단된 상태면 `resumeAgentBackground()`를 자동 호출하여 백그라운드로 재개한다.

---

## 5. 내 프로젝트(Multi-Agent Workflow Builder)에 적용할 패턴

### 코디네이터 패턴에서 차용할 것

1. **"Synthesis" 원칙**: 에이전트 결과를 받으면 오케스트레이터가 직접 이해하고 구체적인 스펙을 작성한 후 다음 에이전트에게 전달. 결과를 그대로 패스스루하는 안티패턴 방지.

2. **Continue vs Spawn 결정 로직**: 컨텍스트 겹침 정도에 따라 기존 에이전트를 계속할지 새로 스폰할지 결정.
   - 높은 컨텍스트 겹침 → 계속 (SendMessage)
   - 낮은 컨텍스트 겹침 → 새 스폰 (AgentTool)

3. **동시성 제약**: 읽기 작업은 병렬 자유, 쓰기 작업은 같은 파일셋에 직렬화.

4. **Phase 기반 워크플로**: Research → Synthesis → Implementation → Verification의 명시적 단계 분리.

### 에이전트 정의 방식에서 차용할 것

1. **`whenToUse` 필드**: 에이전트 정의에 LLM이 언제 이 에이전트를 써야 하는지 설명을 포함. 오케스트레이터가 이 설명을 보고 라우팅 판단.

2. **도구 allowlist/denylist 분리**: 에이전트마다 접근 가능한 도구를 명시적으로 제한. 역할에 맞는 최소 권한 원칙.

3. **`omitClaudeMd`**: 빠른 특화 에이전트(Explore)는 프로젝트 컨벤션 문서를 생략하여 토큰 절약.

4. **`source` 타입 구분**: built-in / user / plugin 소스를 구분하여 신뢰 레벨 관리. 사용자 정의 에이전트와 시스템 에이전트를 다르게 처리.

5. **`getSystemPrompt(ctx?)`**: 시스템 프롬프트를 정적 문자열이 아니라 함수로 정의하여 런타임 컨텍스트(사용 가능한 도구, 현재 설정 등)를 반영.

### 통신 패턴에서 차용할 것

1. **task-notification XML 패턴**: 에이전트 완료 결과를 user-role 메시지에 구조화된 XML로 래핑하여 코디네이터가 일반 대화와 에이전트 결과를 구분할 수 있게.

2. **자급자족 프롬프트 원칙**: 워커는 부모 컨텍스트를 볼 수 없으므로, 프롬프트에 모든 필요 정보(파일 경로, 라인 번호, 완료 기준)를 포함해야 함.

3. **메일박스 기반 비동기 통신**: 직접 호출 대신 파일 시스템 메일박스로 비동기 메시지 교환. 에이전트 라이프사이클과 통신을 분리.

4. **브로드캐스트 (`*`) vs 유니캐스트**: 팀 전체에 알릴 때와 특정 에이전트에게만 보낼 때 구분.

---

## 6. 핵심 코드 스니펫

### 코디네이터 모드 판별 + 세션 복원

```typescript
// coordinatorMode.ts

export function isCoordinatorMode(): boolean {
  if (feature('COORDINATOR_MODE')) {
    return isEnvTruthy(process.env.CLAUDE_CODE_COORDINATOR_MODE)
  }
  return false
}

// 세션 재개 시 모드 불일치 자동 수정
export function matchSessionMode(
  sessionMode: 'coordinator' | 'normal' | undefined,
): string | undefined {
  if (!sessionMode) return undefined
  const currentIsCoordinator = isCoordinatorMode()
  const sessionIsCoordinator = sessionMode === 'coordinator'
  if (currentIsCoordinator === sessionIsCoordinator) return undefined
  // 환경변수를 라이브로 플립 — isCoordinatorMode()가 캐시 없이 읽음
  if (sessionIsCoordinator) {
    process.env.CLAUDE_CODE_COORDINATOR_MODE = '1'
  } else {
    delete process.env.CLAUDE_CODE_COORDINATOR_MODE
  }
  return sessionIsCoordinator ? 'Entered coordinator mode...' : 'Exited coordinator mode...'
}
```

### 워커 컨텍스트 주입 (코디네이터가 워커 도구 목록을 알려주는 방식)

```typescript
// coordinatorMode.ts

export function getCoordinatorUserContext(
  mcpClients: ReadonlyArray<{ name: string }>,
  scratchpadDir?: string,
): { [k: string]: string } {
  // 코디네이터 모드가 아니면 빈 객체 반환
  if (!isCoordinatorMode()) return {}

  // SIMPLE 모드면 최소 도구만, 아니면 전체 도구 목록
  const workerTools = isEnvTruthy(process.env.CLAUDE_CODE_SIMPLE)
    ? [BASH_TOOL_NAME, FILE_READ_TOOL_NAME, FILE_EDIT_TOOL_NAME].sort().join(', ')
    : Array.from(ASYNC_AGENT_ALLOWED_TOOLS)
        .filter(name => !INTERNAL_WORKER_TOOLS.has(name))
        .sort().join(', ')

  return { workerToolsContext: `Workers spawned via the ${AGENT_TOOL_NAME} tool have access to: ${workerTools}` }
}
```

### AgentTool 입력 스키마 핵심

```typescript
// AgentTool.tsx

const baseInputSchema = z.object({
  description: z.string(),       // 3-5단어 설명
  prompt: z.string(),            // 자급자족 프롬프트
  subagent_type: z.string().optional(),
  model: z.enum(['sonnet', 'opus', 'haiku']).optional(),
  run_in_background: z.boolean().optional(),
})
// + 팀 모드 파라미터: name, team_name, mode
// + 격리: isolation ('worktree' | 'remote'), cwd
```

### runAgent — 서브에이전트 초기화의 핵심 시그니처

```typescript
// runAgent.ts

export async function* runAgent({
  agentDefinition,    // 에이전트 타입 정의 (시스템 프롬프트, 도구 목록 등)
  promptMessages,     // 초기 프롬프트 메시지들
  toolUseContext,     // 부모 컨텍스트 (MCP 클라이언트, 앱 상태 등)
  canUseTool,
  isAsync,
  availableTools,     // 부모가 사전에 계산한 도구 풀 (순환 의존성 방지)
  allowedTools,       // 허용된 도구 목록 (부모 승인이 누수되지 않도록 교체)
  override,           // agentId, systemPrompt, abortController 오버라이드
  model,
  worktreePath,
  ...
}): AsyncGenerator<Message, void>
```

### SendMessageTool 라우팅 로직

```typescript
// SendMessageTool.ts — call() 함수의 라우팅 우선순위

async call(input, context, canUseTool, assistantMessage) {
  // 1. bridge: 주소 → 원격 Claude 세션 (HTTPS)
  if (addr.scheme === 'bridge') { return postInterClaudeMessage(...) }

  // 2. uds: 주소 → 로컬 Unix Domain Socket
  if (addr.scheme === 'uds') { return sendToUdsSocket(...) }

  // 3. 등록된 에이전트 이름/ID → 인메모리 큐 또는 자동 재개
  if (appState.agentNameRegistry.has(input.to)) {
    if (task.status === 'running') {
      return queuePendingMessage(agentId, input.message, ...)  // 메모리 큐
    } else {
      return resumeAgentBackground({ agentId, prompt: input.message, ... })  // 자동 재개
    }
  }

  // 4. broadcast (*) → 모든 팀원에게 writeToMailbox
  if (input.to === '*') { return handleBroadcast(...) }

  // 5. 일반 유니캐스트 → writeToMailbox (파일 기반)
  return handleMessage(input.to, input.message, ...)
}
```

### 내장 에이전트 정의 패턴 (BuiltInAgentDefinition)

```typescript
// generalPurposeAgent.ts — 가장 기본적인 패턴

export const GENERAL_PURPOSE_AGENT: BuiltInAgentDefinition = {
  agentType: 'general-purpose',
  whenToUse: 'General-purpose agent for researching complex questions...',
  tools: ['*'],           // 모든 도구 허용
  source: 'built-in',
  getSystemPrompt: () => `You are an agent for Claude Code...`,
}

// verificationAgent.ts — 특화된 패턴
export const VERIFICATION_AGENT: BuiltInAgentDefinition = {
  agentType: 'verification',
  color: 'red',
  background: true,
  disallowedTools: [AGENT_TOOL_NAME, FILE_EDIT_TOOL_NAME, FILE_WRITE_TOOL_NAME, ...],
  model: 'inherit',
  getSystemPrompt: () => VERIFICATION_SYSTEM_PROMPT,  // 매우 상세한 검증 지침
  criticalSystemReminder_EXPERIMENTAL: '...',  // 매 턴 주입되는 리마인더
}
```
