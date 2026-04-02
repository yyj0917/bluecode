# 04. 토큰 관리 시스템 분석

> 분석 대상: Claude Code 소스코드의 토큰 예산, 대화 압축, 비용 추적 시스템

---

## 1. 토큰 예산 시스템 (tokenBudget.ts)

### 1.1 예산 파서 (`src/utils/tokenBudget.ts`)

사용자 입력에서 토큰 예산을 자연어로 파싱하는 유틸리티다. 세 가지 패턴을 인식한다.

```typescript
// 입력 시작 단축형: "+500k", "+2m"
const SHORTHAND_START_RE = /^\s*\+(\d+(?:\.\d+)?)\s*(k|m|b)\b/i

// 입력 끝 단축형: "do the work +500k."
const SHORTHAND_END_RE = /\s\+(\d+(?:\.\d+)?)\s*(k|m|b)\s*[.!?]?\s*$/i

// 장문 형태: "use 2M tokens", "spend 500k tokens"
const VERBOSE_RE = /\b(?:use|spend)\s+(\d+(?:\.\d+)?)\s*(k|m|b)\s*tokens?\b/i

const MULTIPLIERS = { k: 1_000, m: 1_000_000, b: 1_000_000_000 }
```

- `parseTokenBudget(text)` → `number | null`
- `findTokenBudgetPositions(text)` → UI에서 예산 텍스트 하이라이트 위치 반환
- `getBudgetContinuationMessage(pct, turnTokens, budget)` → "Stopped at 87% of token target (87,000 / 100,000). Keep working — do not summarize."

### 1.2 예산 트래커 (`src/query/tokenBudget.ts`)

쿼리 루프 내에서 턴별 토큰 소비를 추적하며 계속 진행할지(continue) 멈출지(stop) 결정한다.

```typescript
export type BudgetTracker = {
  continuationCount: number    // 지금까지 continue 결정 횟수
  lastDeltaTokens: number      // 직전 체크와의 토큰 증분
  lastGlobalTurnTokens: number // 직전 체크 시점의 누적 토큰
  startedAt: number            // 예산 추적 시작 타임스탬프
}

export type TokenBudgetDecision =
  | { action: 'continue'; nudgeMessage: string; continuationCount: number; pct: number; turnTokens: number; budget: number }
  | { action: 'stop'; completionEvent: { continuationCount: number; pct: number; turnTokens: number; budget: number; diminishingReturns: boolean; durationMs: number } | null }
```

**핵심 의사결정 로직**

```typescript
const COMPLETION_THRESHOLD = 0.9   // 예산의 90% 도달 시 stop 검토
const DIMINISHING_THRESHOLD = 500  // 연속 2회 체크에서 500 토큰 미만 증분 → 수확 체감 판정

export function checkTokenBudget(
  tracker: BudgetTracker,
  agentId: string | undefined,  // 서브에이전트면 예산 관리 안 함
  budget: number | null,
  globalTurnTokens: number,
): TokenBudgetDecision {
  // 서브에이전트이거나 예산 없으면 즉시 stop (예산 관리 불필요)
  if (agentId || budget === null || budget <= 0) {
    return { action: 'stop', completionEvent: null }
  }

  const pct = Math.round((turnTokens / budget) * 100)
  const deltaSinceLastCheck = globalTurnTokens - tracker.lastGlobalTurnTokens

  // 수확 체감: 3회 이상 continue하면서 연속으로 500토큰 미만 증분 시
  const isDiminishing =
    tracker.continuationCount >= 3 &&
    deltaSinceLastCheck < DIMINISHING_THRESHOLD &&
    tracker.lastDeltaTokens < DIMINISHING_THRESHOLD

  // 아직 90% 미만이고 수확 체감 아니면 계속 진행
  if (!isDiminishing && turnTokens < budget * COMPLETION_THRESHOLD) {
    tracker.continuationCount++
    return { action: 'continue', nudgeMessage: getBudgetContinuationMessage(...) }
  }

  // 수확 체감이거나 이미 continuation이 있었으면 stop + 완료 이벤트 기록
  return { action: 'stop', completionEvent: { ... } }
}
```

**요약**
- 입력/출력 토큰을 따로 관리하지 않고, `globalTurnTokens`라는 단일 누적 값으로 관리
- 예산 초과 시 모델 변경이나 압축 트리거가 아니라 **작업을 중단**하는 방식
- 수확 체감 감지로 무의미한 반복 루프 방지 (회로 차단기 역할)
- 서브에이전트(`agentId` 있음)는 예산 추적에서 제외

---

## 2. API 쿼리 설정 (`src/query/config.ts`)

```typescript
export type QueryConfig = {
  sessionId: SessionId
  gates: {
    streamingToolExecution: boolean  // 스트리밍 도구 실행 (Statsig 게이트)
    emitToolUseSummaries: boolean    // 도구 요약 생성 (env: CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES)
    isAnt: boolean                   // 내부 Anthropic 사용자 (USER_TYPE=ant)
    fastModeEnabled: boolean         // 빠른 모드 (기본 활성, CLAUDE_CODE_DISABLE_FAST_MODE로 비활성화)
  }
}
```

`buildQueryConfig()`는 쿼리 진입 시 한 번만 스냅샷을 찍어 불변 설정 객체로 만든다. Statsig feature gate는 쿼리 도중 변경될 수 있으나(`CACHED_MAY_BE_STALE`), 쿼리 내에서는 고정된 값을 사용한다.

**주요 특징**
- 모델별 별도 설정은 이 파일이 아닌 `src/utils/model/configs.ts`에서 관리
- 재시도(retry)와 타임아웃은 `src/services/api/client.ts`에서 Anthropic SDK 클라이언트 생성 시 설정
- 스트리밍은 Statsig 실험(`tengu_streaming_tool_execution2`)으로 제어
- Fast mode는 Opus 4.6 전용 기능으로, 가격 티어가 달라짐 ($5/$25 → $30/$150 per Mtok)

---

## 3. 대화 압축 (`src/services/compact/`)

### 3.1 컨텍스트 윈도우 관리 및 임계값 (`autoCompact.ts`)

```typescript
// 요약 출력에 예약하는 토큰 (실측 p99.99 기준 17,387 → 여유분 포함 20,000)
const MAX_OUTPUT_TOKENS_FOR_SUMMARY = 20_000

export function getEffectiveContextWindowSize(model: string): number {
  // 컨텍스트 윈도우에서 요약 출력 예약분을 뺀 실제 사용 가능 크기
  const reserved = Math.min(getMaxOutputTokensForModel(model), MAX_OUTPUT_TOKENS_FOR_SUMMARY)
  let contextWindow = getContextWindowForModel(model, getSdkBetas())
  return contextWindow - reserved
}

// 오토컴팩트 임계값들
export const AUTOCOMPACT_BUFFER_TOKENS = 13_000   // 임계값보다 13k 여유를 두고 압축 시작
export const WARNING_THRESHOLD_BUFFER_TOKENS = 20_000  // 경고 표시 시작
export const ERROR_THRESHOLD_BUFFER_TOKENS = 20_000    // 에러 표시 시작
export const MANUAL_COMPACT_BUFFER_TOKENS = 3_000      // 블로킹(입력 차단) 직전
const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3         // 연속 실패 시 회로 차단기
```

**토큰 경고 상태 계산**

```typescript
export function calculateTokenWarningState(tokenUsage: number, model: string) {
  // autoCompact 임계값 = effectiveContextWindow - 13,000
  const autoCompactThreshold = getAutoCompactThreshold(model)

  return {
    percentLeft: Math.max(0, Math.round(((threshold - tokenUsage) / threshold) * 100)),
    isAboveWarningThreshold: tokenUsage >= (threshold - 20_000),
    isAboveErrorThreshold: tokenUsage >= (threshold - 20_000),
    isAboveAutoCompactThreshold: isAutoCompactEnabled() && tokenUsage >= autoCompactThreshold,
    isAtBlockingLimit: tokenUsage >= (effectiveContextWindow - 3_000),
  }
}
```

### 3.2 압축 트리거 결정 로직

```
[사용자 입력] → shouldAutoCompact() 체크
  ├── session_memory 또는 compact 소스이면 스킵 (재귀 방지)
  ├── contextCollapse 모드이면 스킵 (collapse가 컨텍스트 관리 담당)
  ├── REACTIVE_COMPACT 실험 중이면 스킵
  └── tokenCount >= autoCompactThreshold이면 압축 실행

autoCompactIfNeeded() 실행 순서:
  1. 세션 메모리 압축 시도 (trySessionMemoryCompaction)
     성공 → messages 교체, 완료
  2. 전체 대화 압축 (compactConversation)
     성공 → messages 교체, 완료
  3. 연속 실패 3회 → 회로 차단기 작동, 이후 압축 스킵
```

### 3.3 마이크로컴팩트 (microCompact.ts)

전체 대화 요약이 아닌, 오래된 도구 호출 결과만 선택적으로 제거하는 경량 압축.

**압축 가능 도구 목록**

```typescript
const COMPACTABLE_TOOLS = new Set<string>([
  FILE_READ_TOOL_NAME,      // Read
  ...SHELL_TOOL_NAMES,      // Bash
  GREP_TOOL_NAME,           // Grep
  GLOB_TOOL_NAME,           // Glob
  WEB_SEARCH_TOOL_NAME,     // WebSearch
  WEB_FETCH_TOOL_NAME,      // WebFetch
  FILE_EDIT_TOOL_NAME,      // Edit
  FILE_WRITE_TOOL_NAME,     // Write
])
```

**두 가지 마이크로컴팩트 경로**

1. **시간 기반 트리거** (Time-Based): 마지막 어시스턴트 메시지로부터 일정 시간(분 단위, GrowthBook 설정) 경과 시 발동. 서버 캐시가 만료됐다고 판단하고 최근 N개를 제외한 도구 결과를 내용 비움(content-clear). 결과를 `[Old tool result content cleared]`로 교체.

2. **캐시드 마이크로컴팩트** (Cached MC, ant 전용): 서버 측 캐시를 무효화하지 않으면서 캐시 편집 API(`cache_edits`)를 통해 도구 결과를 제거. 로컬 메시지는 변경하지 않고 API 레이어에서 처리.

**토큰 추정 방식**

```typescript
// 이미지/문서: 실제 크기와 무관하게 2,000토큰 고정
const IMAGE_MAX_TOKEN_SIZE = 2000

// 텍스트: 바이트 수 / 4 (문자당 0.25 토큰 근사치)
function roughTokenCountEstimation(content: string, bytesPerToken = 4): number {
  return Math.round(content.length / bytesPerToken)
}

// JSON 파일: 단일문자 토큰이 많아 bytes/token = 2로 계산
function bytesPerTokenForFileType(fileExtension: string): number {
  switch (fileExtension) {
    case 'json': case 'jsonl': case 'jsonc': return 2
    default: return 4
  }
}

// 메시지 추정값에 4/3 패딩 적용 (보수적 과대추정)
return Math.ceil(totalTokens * (4 / 3))
```

### 3.4 압축 프롬프트 구조 (`prompt.ts`)

전체 대화 압축 시 Claude에게 전달하는 지시 구조:

```
[NO_TOOLS_PREAMBLE]     → 도구 호출 금지 강제 명령
[BASE_COMPACT_PROMPT]   → 9개 섹션 요약 지시:
  1. Primary Request and Intent
  2. Key Technical Concepts
  3. Files and Code Sections (코드 스니펫 포함)
  4. Errors and fixes
  5. Problem Solving
  6. All user messages
  7. Pending Tasks
  8. Current Work
  9. Optional Next Step
[NO_TOOLS_TRAILER]      → 도구 금지 재강조
```

출력 구조:
- `<analysis>...</analysis>`: 내부 추론 스크래치패드 (최종 컨텍스트에서 제거됨)
- `<summary>...</summary>`: 실제 저장되는 요약 내용

---

## 4. 도구 사용 요약 (`src/services/toolUseSummary/toolUseSummaryGenerator.ts`)

도구 호출 배치가 완료된 후 Haiku 모델을 사용해 1줄 요약 레이블을 생성한다. 모바일 앱의 단일 행 표시용이며 약 30자에서 잘린다.

```typescript
const TOOL_USE_SUMMARY_SYSTEM_PROMPT = `Write a short summary label describing what these tool calls accomplished.
It appears as a single-line row in a mobile app and truncates around 30 characters...`

// 예시 출력:
// "Searched in auth/"
// "Fixed NPE in UserService"
// "Created signup endpoint"

type ToolInfo = {
  name: string   // 도구 이름
  input: unknown // 도구 입력 (300자로 잘림)
  output: unknown // 도구 결과 (300자로 잘림)
}

export async function generateToolUseSummary({
  tools,
  signal,
  isNonInteractiveSession,
  lastAssistantText,  // 어시스턴트의 마지막 텍스트 (의도 파악용, 200자)
}): Promise<string | null>
```

**특징**
- Haiku 모델 사용 (저렴하고 빠름, `queryHaiku()` 함수 호출)
- 프롬프트 캐싱 활성화 (`enablePromptCaching: true`)
- 실패해도 null 반환 (비핵심 기능, 에러 무시)
- 도구별 토큰 추적 데이터는 별도로 구조화되지 않음 (요약 텍스트만 생성)

---

## 5. 비용/사용량 명령어

### 5.1 비용 추적 구조 (`src/cost-tracker.ts`)

**세션 상태 저장/복원**

```typescript
type StoredCostState = {
  totalCostUSD: number
  totalAPIDuration: number
  totalAPIDurationWithoutRetries: number
  totalToolDuration: number
  totalLinesAdded: number
  totalLinesRemoved: number
  lastDuration: number | undefined
  modelUsage: { [modelName: string]: ModelUsage } | undefined
}
```

세션 종료 시 `saveCurrentSessionCosts()`가 프로젝트 설정 파일에 저장. 다음 세션 시작 시 `restoreCostStateForSession()`으로 동일 세션 ID 확인 후 복원.

**모델별 사용량 누적**

```typescript
// 모델 단축명(canonical name)으로 집계
function addToTotalModelUsage(cost: number, usage: Usage, model: string): ModelUsage {
  const modelUsage = getUsageForModel(model) ?? { inputTokens: 0, outputTokens: 0, ... }
  modelUsage.inputTokens += usage.input_tokens
  modelUsage.outputTokens += usage.output_tokens
  modelUsage.cacheReadInputTokens += usage.cache_read_input_tokens ?? 0
  modelUsage.cacheCreationInputTokens += usage.cache_creation_input_tokens ?? 0
  modelUsage.webSearchRequests += usage.server_tool_use?.web_search_requests ?? 0
  modelUsage.costUSD += cost
  return modelUsage
}
```

**사용자에게 보여주는 비용 출력 형태**

```
Total cost:            $0.1234
Total duration (API):  1m 23s
Total duration (wall): 2m 45s
Total code changes:    42 lines added, 17 lines removed
Usage by model:
        claude-sonnet-4-6:   1,234 input, 567 output, 890 cache read, 123 cache write ($0.0234)
          claude-haiku-4-5:     234 input, 89 output, 45 cache read, 12 cache write ($0.0012)
```

- 비용 형식: $0.5 이하는 소수점 4자리, 초과 시 소수점 2자리
- `/cost` 명령어: API 구독자면 "구독 사용 중" 메시지, 그렇지 않으면 위 형태 출력

### 5.2 비용 계산 공식 (`src/utils/modelCost.ts`)

```typescript
// 모든 가격은 "per million tokens" 단위 (USD)
export type ModelCosts = {
  inputTokens: number            // 일반 입력 토큰 가격
  outputTokens: number           // 출력 토큰 가격
  promptCacheWriteTokens: number // 프롬프트 캐시 생성 가격
  promptCacheReadTokens: number  // 프롬프트 캐시 읽기 가격
  webSearchRequests: number      // 웹 검색 1회당 가격 (고정)
}

// 비용 계산 공식
function tokensToUSDCost(modelCosts: ModelCosts, usage: Usage): number {
  return (
    (usage.input_tokens / 1_000_000) * modelCosts.inputTokens +
    (usage.output_tokens / 1_000_000) * modelCosts.outputTokens +
    ((usage.cache_read_input_tokens ?? 0) / 1_000_000) * modelCosts.promptCacheReadTokens +
    ((usage.cache_creation_input_tokens ?? 0) / 1_000_000) * modelCosts.promptCacheWriteTokens +
    (usage.server_tool_use?.web_search_requests ?? 0) * modelCosts.webSearchRequests
  )
}
```

**모델별 가격 테이블**

| 모델 | 입력 ($/Mtok) | 출력 ($/Mtok) | 캐시 쓰기 | 캐시 읽기 |
|------|--------------|--------------|-----------|-----------|
| claude-3-5-haiku | $0.80 | $4 | $1 | $0.08 |
| claude-haiku-4-5 | $1 | $5 | $1.25 | $0.10 |
| claude-sonnet-4-6 (및 이전 Sonnet) | $3 | $15 | $3.75 | $0.30 |
| claude-opus-4 / 4.1 | $15 | $75 | $18.75 | $1.50 |
| claude-opus-4-5 / 4.6 (일반) | $5 | $25 | $6.25 | $0.50 |
| claude-opus-4-6 (fast mode) | $30 | $150 | $37.50 | $3.00 |
| 웹 검색 | - | - | - | $0.01/회 |

미지 모델은 `COST_TIER_5_25` ($5/$25) 폴백 적용 후 `tengu_unknown_model_cost` 이벤트 기록.

---

## 6. 내 프로젝트에 적용할 패턴

### 6.1 토큰 트래커 설계 (에이전트별, 모델별 분리 추적)

Claude Code는 세션 단위로 모델별 누적을 추적한다. 에이전트 기반 시스템이라면 에이전트 ID를 키로 분리 추적하는 것이 좋다.

```typescript
// 권장 데이터 구조
type AgentTokenUsage = {
  agentId: string
  model: string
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

type SessionTokenState = {
  sessionId: string
  totalCostUSD: number
  byAgent: Map<string, AgentTokenUsage>
  byModel: Map<string, AgentTokenUsage>  // 모델명으로 집계
}

// 업데이트 함수
function recordUsage(
  state: SessionTokenState,
  agentId: string,
  model: string,
  usage: ApiUsage,
  cost: number,
): void {
  // 에이전트별 기록
  const agentUsage = state.byAgent.get(agentId) ?? createEmptyUsage(agentId, model)
  agentUsage.inputTokens += usage.input_tokens
  agentUsage.outputTokens += usage.output_tokens
  agentUsage.cacheReadInputTokens += usage.cache_read_input_tokens ?? 0
  agentUsage.cacheCreationInputTokens += usage.cache_creation_input_tokens ?? 0
  agentUsage.costUSD += cost
  agentUsage.turnCount++
  agentUsage.lastUpdatedAt = Date.now()
  state.byAgent.set(agentId, agentUsage)

  // 모델별 기록
  const modelUsage = state.byModel.get(model) ?? createEmptyUsage('_all', model)
  modelUsage.inputTokens += usage.input_tokens
  // ... (동일하게 누적)
  state.byModel.set(model, modelUsage)

  state.totalCostUSD += cost
}
```

### 6.2 비용 계산 로직

Claude Code의 `tokensToUSDCost()` 패턴을 그대로 채택한다.

```typescript
const MODEL_PRICING: Record<string, ModelCosts> = {
  'claude-sonnet-4-6': { inputTokens: 3, outputTokens: 15, cacheWrite: 3.75, cacheRead: 0.3, webSearch: 0.01 },
  'claude-haiku-4-5':  { inputTokens: 1, outputTokens: 5, cacheWrite: 1.25, cacheRead: 0.1, webSearch: 0.01 },
  // ...
}

function calculateCost(model: string, usage: ApiUsage): number {
  const pricing = MODEL_PRICING[model] ?? MODEL_PRICING['claude-sonnet-4-6']  // 폴백
  return (
    (usage.input_tokens / 1_000_000) * pricing.inputTokens +
    (usage.output_tokens / 1_000_000) * pricing.outputTokens +
    ((usage.cache_read_input_tokens ?? 0) / 1_000_000) * pricing.cacheRead +
    ((usage.cache_creation_input_tokens ?? 0) / 1_000_000) * pricing.cacheWrite +
    (usage.web_search_requests ?? 0) * pricing.webSearch
  )
}
```

### 6.3 예산 초과 시 자동 모델 다운그레이드 전략

Claude Code 자체는 모델 자동 다운그레이드를 구현하지 않는다(사용자가 명시적으로 모델 선택). 그러나 에이전트 시스템 구축 시 다음 패턴을 권장한다.

```typescript
type BudgetPolicy = {
  softLimit: number      // 이 금액 초과 시 경고 + 저렴한 모델로 전환 검토
  hardLimit: number      // 이 금액 초과 시 요청 차단
  modelFallbackChain: string[]  // 순서대로 더 저렴한 모델로 대체
}

const DEFAULT_POLICY: BudgetPolicy = {
  softLimit: 1.0,   // $1 초과 시 경고
  hardLimit: 5.0,   // $5 초과 시 차단
  modelFallbackChain: [
    'claude-opus-4-6',    // 최고 성능
    'claude-sonnet-4-6',  // 균형
    'claude-haiku-4-5',   // 저비용
  ]
}

function selectModelWithBudget(
  currentCost: number,
  preferredModel: string,
  policy: BudgetPolicy,
): string {
  if (currentCost < policy.softLimit) {
    return preferredModel
  }
  // soft limit 초과 시 다음 단계 모델로
  const currentIdx = policy.modelFallbackChain.indexOf(preferredModel)
  const nextIdx = Math.min(currentIdx + 1, policy.modelFallbackChain.length - 1)
  return policy.modelFallbackChain[nextIdx]
}
```

Claude Code의 토큰 예산(`checkTokenBudget`)과 달리, 비용 기반 다운그레이드는 API 호출 전에 실행되어야 한다.

### 6.4 대시보드에 보여줄 데이터 구조

Claude Code의 `formatTotalCost()`와 `StoredCostState`를 참고한 대시보드 모델:

```typescript
type DashboardData = {
  session: {
    id: string
    startedAt: string
    totalCostUSD: number
    totalDurationMs: number
    apiDurationMs: number          // API 순수 시간 (재시도 제외)
    apiDurationWithRetriesMs: number
    toolDurationMs: number
    codeChanges: {
      linesAdded: number
      linesRemoved: number
    }
  }
  byModel: Array<{
    model: string
    displayName: string            // "claude-sonnet-4-6"
    inputTokens: number
    outputTokens: number
    cacheReadInputTokens: number
    cacheCreationInputTokens: number
    webSearchRequests: number
    costUSD: number
    turnCount: number
    contextWindow: number          // 이 모델의 최대 컨텍스트 창 크기
    maxOutputTokens: number
  }>
  contextUsage: {
    currentTokens: number          // 현재 사용 중인 토큰 수
    contextWindow: number          // 전체 컨텍스트 윈도우
    percentUsed: number            // 0~100
    isNearLimit: boolean           // 80% 초과 여부
    autoCompactEnabled: boolean
  }
  compaction: {
    wasCompactedThisSession: boolean
    compactionCount: number
    tokensSavedByMicrocompact: number
  }
}
```

**컨텍스트 사용량 계산 참고**

`tokenCountWithEstimation()`의 방식:
1. 마지막 어시스턴트 메시지의 API 응답 usage에서 `input + cache_creation + cache_read + output` 합산
2. 그 이후 추가된 메시지들은 rough 추정(`chars / 4`) 로 더함
3. 이미지/문서는 2,000토큰 고정
4. JSON 파일은 `chars / 2`로 계산

---

## 참고: 토큰 예산 vs 컨텍스트 윈도우 구분

| 개념 | 설명 | 관련 코드 |
|------|------|-----------|
| 토큰 예산 (token budget) | 사용자가 지정하는 작업 목표 토큰 수 (+500k, use 2M tokens) | `src/utils/tokenBudget.ts`, `src/query/tokenBudget.ts` |
| 컨텍스트 윈도우 (context window) | 모델이 처리할 수 있는 최대 토큰 수 (모델 고정값) | `src/utils/context.ts`, `getContextWindowForModel()` |
| 유효 컨텍스트 윈도우 | 컨텍스트 윈도우 - 요약 출력 예약분 | `getEffectiveContextWindowSize()` |
| 오토컴팩트 임계값 | 유효 컨텍스트 윈도우 - 13,000 토큰 | `getAutoCompactThreshold()` |
| 블로킹 임계값 | 유효 컨텍스트 윈도우 - 3,000 토큰 (이 이상이면 입력 차단) | `calculateTokenWarningState()` |
| 글로벌 턴 토큰 | 현재 작업에서 누적된 토큰 수 (비용 청구 기준이 아닌 진행도 측정) | `checkTokenBudget()` |
