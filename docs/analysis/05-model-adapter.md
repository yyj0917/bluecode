# 05. Model Adapter & API 클라이언트 분석

> 분석 대상: `src/services/api/`, `src/query/config.ts`, `src/query/deps.ts`, `src/query/stopHooks.ts`, `src/utils/model/`

---

## 1. API 클라이언트 구조

### 전체 호출 흐름

```
query.ts (queryLoop)
  └─ queryModelWithStreaming()          ← deps.ts의 callModel
       └─ queryModel()                  ← 실제 요청 조립 + 전송
            ├─ getAnthropicClient()     ← 클라이언트 생성 (client.ts)
            ├─ withRetry()              ← 재시도 래퍼 (withRetry.ts)
            │    └─ anthropic.beta.messages.create({ stream: true })
            └─ for await (part of stream)  ← 이벤트 파싱 루프
```

### getAnthropicClient() — 멀티 프로바이더 클라이언트 팩토리

`src/services/api/client.ts`의 `getAnthropicClient()`는 환경변수를 보고 4가지 클라이언트 중 하나를 생성한다.

```typescript
// src/services/api/client.ts
export async function getAnthropicClient({
  apiKey,
  maxRetries,
  model,
  fetchOverride,
  source,
}: {
  apiKey?: string
  maxRetries: number
  model?: string
  fetchOverride?: ClientOptions['fetch']
  source?: string
}): Promise<Anthropic> {
  // 공통 기본 옵션
  const ARGS = {
    defaultHeaders,
    maxRetries,
    timeout: parseInt(process.env.API_TIMEOUT_MS || String(600 * 1000), 10),
    dangerouslyAllowBrowser: true,
    fetchOptions: getProxyFetchOptions({ forAnthropicAPI: true }),
  }

  // 프로바이더 분기
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_BEDROCK)) {
    const { AnthropicBedrock } = await import('@anthropic-ai/bedrock-sdk')
    return new AnthropicBedrock({ ...ARGS, awsRegion, ... }) as unknown as Anthropic
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_FOUNDRY)) {
    const { AnthropicFoundry } = await import('@anthropic-ai/foundry-sdk')
    return new AnthropicFoundry({ ...ARGS, azureADTokenProvider }) as unknown as Anthropic
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_VERTEX)) {
    const { AnthropicVertex } = await import('@anthropic-ai/vertex-sdk')
    return new AnthropicVertex({ ...ARGS, region, googleAuth }) as unknown as Anthropic
  }

  // 기본 Anthropic 1P API
  return new Anthropic({
    apiKey: isClaudeAISubscriber() ? null : apiKey || getAnthropicApiKey(),
    authToken: isClaudeAISubscriber() ? getClaudeAIOAuthTokens()?.accessToken : undefined,
    ...ARGS,
  })
}
```

**핵심 포인트:**
- `maxRetries: 0`을 SDK에 전달한다. 재시도는 `withRetry()`에서 직접 제어한다.
- 모든 요청에 `x-app: cli`, `User-Agent`, `X-Claude-Code-Session-Id` 헤더가 붙는다.
- `buildFetch()`가 내부 fetch를 래핑해 `x-client-request-id`(UUID)를 자동 주입한다 — 타임아웃 발생 시 서버 로그와 상관관계를 맺기 위해서.

### 요청 파라미터 조립 — paramsFromContext()

`queryModel()` 내부의 `paramsFromContext(retryContext)` 클로저가 매 retry마다 파라미터를 생성한다.

```typescript
const paramsFromContext = (retryContext: RetryContext) => {
  return {
    model: normalizeModelStringForAPI(options.model),  // [1m] 접미사 제거
    messages: addCacheBreakpoints(messagesForAPI, ...),
    system,
    tools: allTools,
    betas: betasParams,
    metadata: getAPIMetadata(),
    max_tokens: retryContext.maxTokensOverride || getMaxOutputTokensForModel(options.model),
    thinking,
    temperature: !hasThinking ? (options.temperatureOverride ?? 1) : undefined,
    output_config: { effort, task_budget, format },
    speed: isFastModeForRetry ? 'fast' : undefined,
    ...extraBodyParams,
  }
}
```

retry 컨텍스트에서 `maxTokensOverride`가 있으면 우선 사용한다 — 컨텍스트 윈도우 초과 400 에러 복구용.

---

## 2. 스트리밍 처리

### 스트리밍 요청 개시

```typescript
// src/services/api/claude.ts — queryModel() 내부
const result = await anthropic.beta.messages
  .create(
    { ...params, stream: true },
    {
      signal,
      ...(clientRequestId && {
        headers: { [CLIENT_REQUEST_ID_HEADER]: clientRequestId },
      }),
    },
  )
  .withResponse()  // Response 객체 포함하여 반환

streamRequestId = result.request_id
streamResponse = result.response
stream = result.data  // Stream<BetaRawMessageStreamEvent>
```

**주의:** `BetaMessageStream`의 `partialParse()` (O(n²) 비용)를 피하기 위해 raw stream을 직접 사용한다. tool input 누적은 코드에서 직접 처리한다.

### 이벤트 타입별 처리

```typescript
for await (const part of stream) {
  switch (part.type) {
    case 'message_start': {
      partialMessage = part.message
      ttftMs = Date.now() - start      // TTFT 측정
      usage = updateUsage(usage, part.message?.usage)
      break
    }

    case 'content_block_start':
      switch (part.content_block.type) {
        case 'tool_use':
          // input을 빈 문자열로 초기화 (input_json_delta로 누적)
          contentBlocks[part.index] = { ...part.content_block, input: '' }
          break
        case 'text':
          // text도 빈 문자열로 초기화 (text_delta로 누적)
          contentBlocks[part.index] = { ...part.content_block, text: '' }
          break
        case 'thinking':
          contentBlocks[part.index] = { ...part.content_block, thinking: '', signature: '' }
          break
      }
      break

    case 'content_block_delta': {
      const contentBlock = contentBlocks[part.index]
      switch (delta.type) {
        case 'text_delta':
          contentBlock.text += delta.text
          break
        case 'input_json_delta':
          // tool_use input을 문자열로 누적, 완료 후 JSON.parse
          contentBlock.input += delta.partial_json
          break
        case 'thinking_delta':
          contentBlock.thinking += delta.thinking
          break
        case 'signature_delta':
          contentBlock.signature = delta.signature
          break
      }
      break
    }

    case 'content_block_stop': {
      // 블록 완성 → AssistantMessage 생성 후 yield
      const m: AssistantMessage = {
        message: {
          ...partialMessage,
          content: normalizeContentFromAPI([contentBlock], tools, options.agentId),
        },
        requestId: streamRequestId ?? undefined,
        type: 'assistant',
        uuid: randomUUID(),
        timestamp: new Date().toISOString(),
      }
      newMessages.push(m)
      yield m   // ← 호출자에게 즉시 전달
      break
    }

    case 'message_delta': {
      stopReason = part.delta.stop_reason
      usage = updateUsage(usage, part.usage)

      // 이미 yield된 마지막 메시지에 최종 usage / stop_reason을 직접 변경
      // (object replacement 금지 — transcript 큐가 같은 참조를 들고 있음)
      const lastMsg = newMessages.at(-1)
      if (lastMsg) {
        lastMsg.message.usage = usage
        lastMsg.message.stop_reason = stopReason
      }

      if (stopReason === 'max_tokens') { yield createAssistantAPIErrorMessage(...) }
      if (stopReason === 'model_context_window_exceeded') { yield createAssistantAPIErrorMessage(...) }
      break
    }

    case 'message_stop':
      break
  }

  // StreamEvent도 매 part마다 yield
  yield { type: 'stream', ...part }
}
```

### 스트리밍 idle 타임아웃 워치독

```typescript
const STREAM_IDLE_TIMEOUT_MS = parseInt(process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS || '', 10) || 90_000

function resetStreamIdleTimer(): void {
  clearStreamIdleTimers()
  if (!streamWatchdogEnabled) return

  // 경고: IDLE_TIMEOUT / 2 후
  streamIdleWarningTimer = setTimeout(warnMs => {
    logForDebugging(`Streaming idle warning: no chunks for ${warnMs/1000}s`, { level: 'warn' })
  }, STREAM_IDLE_TIMEOUT_MS / 2, STREAM_IDLE_TIMEOUT_MS / 2)

  // 중단: IDLE_TIMEOUT 후 스트림 강제 종료
  streamIdleTimer = setTimeout(() => {
    streamIdleAborted = true
    releaseStreamResources()
  }, STREAM_IDLE_TIMEOUT_MS)
}

// 매 chunk 수신 시 타이머 리셋
for await (const part of stream) {
  resetStreamIdleTimer()
  // ...
}
```

SDK의 request timeout은 최초 fetch()만 커버하고 스트리밍 body는 커버하지 않기 때문에 별도 워치독이 필요하다.

### 스트림 리소스 해제

```typescript
function releaseStreamResources(): void {
  cleanupStream(stream)
  stream = undefined
  if (streamResponse) {
    streamResponse.body?.cancel().catch(() => {})
    streamResponse = undefined
  }
}
```

V8 힙 외부의 TLS/소켓 버퍼 누수를 막기 위해 generator가 종료될 때 반드시 호출한다.

---

## 3. 스트리밍 중단 메커니즘 (stopHooks.ts)

`handleStopHooks()`는 매 턴이 끝난 후 실행되는 `AsyncGenerator`다. 블로킹 오류나 훅이 중단을 요청하면 `preventContinuation: true`를 반환해 쿼리 루프를 멈춘다.

```typescript
// src/query/stopHooks.ts
export async function* handleStopHooks(
  messagesForQuery: Message[],
  assistantMessages: AssistantMessage[],
  ...
): AsyncGenerator<StreamEvent | ..., StopHookResult> {
  const generator = executeStopHooks(
    permissionMode,
    toolUseContext.abortController.signal,
    ...
  )

  for await (const result of generator) {
    if (result.message) yield result.message

    if (result.blockingError) {
      const userMessage = createUserMessage({ content: getStopHookMessage(result.blockingError), isMeta: true })
      blockingErrors.push(userMessage)
      yield userMessage
    }

    if (result.preventContinuation) {
      preventedContinuation = true
      stopReason = result.stopReason || 'Stop hook prevented continuation'
      yield createAttachmentMessage({ type: 'hook_stopped_continuation', ... })
    }

    // AbortController 신호 확인
    if (toolUseContext.abortController.signal.aborted) {
      yield createUserInterruptionMessage({ toolUse: false })
      return { blockingErrors: [], preventContinuation: true }
    }
  }

  if (preventedContinuation) {
    return { blockingErrors: [], preventContinuation: true }
  }
  return { blockingErrors, preventContinuation: false }
}
```

**중단 트리거:**
1. `result.preventContinuation` — 훅 스크립트가 특정 종료 코드를 반환
2. `abortController.signal.aborted` — 사용자 Ctrl+C 인터럽트
3. `result.blockingError` — 훅 실행 중 블로킹 오류 (루프는 계속하되 오류를 메시지로 주입)

**Teammate 전용 훅:** Stop → TaskCompleted → TeammateIdle 순으로 실행하며, 각 단계에서도 동일한 `preventContinuation` 체크를 수행한다.

---

## 4. 에러 핸들링

### withRetry() — 재시도 엔진

```typescript
// src/services/api/withRetry.ts
export async function* withRetry<T>(
  getClient: () => Promise<Anthropic>,
  operation: (client: Anthropic, attempt: number, context: RetryContext) => Promise<T>,
  options: RetryOptions,
): AsyncGenerator<SystemAPIErrorMessage, T> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES  // 기본값: 10
  let client: Anthropic | null = null
  let consecutive529Errors = options.initialConsecutive529Errors ?? 0

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    if (options.signal?.aborted) throw new APIUserAbortError()

    try {
      // 인증 오류 시 클라이언트 재생성
      if (
        client === null ||
        (lastError instanceof APIError && lastError.status === 401) ||
        isOAuthTokenRevokedError(lastError) ||
        isBedrockAuthError(lastError) ||
        isVertexAuthError(lastError) ||
        isStaleConnectionError(lastError)  // ECONNRESET, EPIPE
      ) {
        // 401/403이면 OAuth 토큰 강제 갱신
        if (lastError?.status === 401 || isOAuthTokenRevokedError(lastError)) {
          await handleOAuth401Error(failedAccessToken)
        }
        client = await getClient()
      }

      return await operation(client, attempt, retryContext)

    } catch (error) {
      // 빠른 실패: 백그라운드 쿼리는 529에서 즉시 포기
      if (is529Error(error) && !shouldRetry529(options.querySource)) {
        throw new CannotRetryError(error, retryContext)
      }

      // 연속 529 → 폴백 모델 전환
      if (is529Error(error)) {
        consecutive529Errors++
        if (consecutive529Errors >= MAX_529_RETRIES) {  // MAX_529_RETRIES = 3
          if (options.fallbackModel) {
            throw new FallbackTriggeredError(options.model, options.fallbackModel)
          }
        }
      }

      // 재시도 딜레이 계산 후 yield (UI에 표시)
      const delayMs = getRetryDelay(attempt, retryAfterHeader)
      yield createSystemAPIErrorMessage(error, delayMs, attempt, maxRetries)
      await sleep(delayMs, options.signal, { abortError })
    }
  }
  throw new CannotRetryError(lastError, retryContext)
}
```

### Exponential Backoff 공식

```typescript
export function getRetryDelay(
  attempt: number,
  retryAfterHeader?: string | null,
  maxDelayMs = 32000,
): number {
  if (retryAfterHeader) {
    const seconds = parseInt(retryAfterHeader, 10)
    if (!isNaN(seconds)) return seconds * 1000
  }

  const baseDelay = Math.min(
    BASE_DELAY_MS * Math.pow(2, attempt - 1),  // BASE_DELAY_MS = 500ms
    maxDelayMs,                                  // 최대 32초
  )
  const jitter = Math.random() * 0.25 * baseDelay  // 25% jitter
  return baseDelay + jitter
}
// attempt 1: 500ms, attempt 2: 1s, attempt 3: 2s, ..., 최대 32s + jitter
```

### 재시도 판단 로직 (`shouldRetry()`)

| 상황 | 행동 |
|---|---|
| `429` (rate limit) | 재시도 (Enterprise/API Key), 구독자는 skip |
| `529` (overloaded) | 포그라운드 소스만 재시도, MAX_529_RETRIES=3 후 폴백 |
| `401` (auth) | API 키 캐시 클리어 후 재시도 |
| `403` (token revoked) | OAuth 토큰 강제 갱신 후 재시도 |
| `408/409` (timeout/lock) | 재시도 |
| `5xx` | 재시도 |
| `APIConnectionError` | 재시도 (ECONNRESET 시 keep-alive 비활성화) |
| `400` (context overflow) | `maxTokensOverride` 조정 후 재시도 |
| Fast mode 에러 | Fast mode 비활성화 후 재시도 |

### 컨텍스트 오버플로우 자동 복구

```typescript
export function parseMaxTokensContextOverflowError(error: APIError) {
  // "input length and `max_tokens` exceed context limit: 188059 + 20000 > 200000"
  const regex = /input length and `max_tokens` exceed context limit: (\d+) \+ (\d+) > (\d+)/
  const match = error.message.match(regex)
  if (!match) return undefined

  const inputTokens = parseInt(match[1], 10)
  const contextLimit = parseInt(match[3], 10)
  const availableContext = Math.max(0, contextLimit - inputTokens - 1000)  // 1000 안전 버퍼

  return { inputTokens, contextLimit }
}
// → retryContext.maxTokensOverride = availableContext
// → 다음 시도에서 줄어든 max_tokens로 재시도
```

### Persistent Retry (무인 모드)

`CLAUDE_CODE_UNATTENDED_RETRY=1` 환경변수 설정 시 429/529에 무한 재시도한다. 최대 백오프 5분, 리셋 캡 6시간. 30초마다 keep-alive yield로 호스트의 idle-kill을 방지한다.

---

## 5. 모델 선택 & 전환 (utils/model/)

### 모델 ID 관리 구조

```typescript
// src/utils/model/configs.ts — 프로바이더별 모델 ID 매핑
export const CLAUDE_SONNET_4_6_CONFIG = {
  firstParty: 'claude-sonnet-4-6',
  bedrock:    'us.anthropic.claude-sonnet-4-6-v1:0',
  vertex:     'claude-sonnet-4-6',
  foundry:    'claude-sonnet-4-6',
} as const satisfies ModelConfig

// ALL_MODEL_CONFIGS에 모든 모델이 등록됨
// ModelStrings = Record<ModelKey, string>  (현재 프로바이더에 맞는 ID)
```

### 모델 선택 우선순위

```typescript
// src/utils/model/model.ts
export function getMainLoopModel(): ModelName {
  const model = getUserSpecifiedModelSetting()
  if (model !== undefined && model !== null) {
    return parseUserSpecifiedModel(model)
  }
  return getDefaultMainLoopModel()
}

// 우선순위:
// 1. /model 명령어로 세션 중 변경된 override (getMainLoopModelOverride())
// 2. --model 플래그 (시작 시 override)
// 3. ANTHROPIC_MODEL 환경변수
// 4. settings.json의 model 설정
// 5. 구독 유형 기반 기본값

export function getDefaultMainLoopModelSetting(): ModelName | ModelAlias {
  if (process.env.USER_TYPE === 'ant') return getDefaultOpusModel() + '[1m]'
  if (isMaxSubscriber() || isTeamPremiumSubscriber()) return getDefaultOpusModel() + '[1m]'
  return getDefaultSonnetModel()  // Pro, Enterprise, Team Standard
}
```

### 별칭(Alias) 해석

```typescript
// src/utils/model/model.ts
export function parseUserSpecifiedModel(modelInput: ModelName | ModelAlias): ModelName {
  const normalizedModel = modelInput.trim().toLowerCase()
  const has1mTag = has1mContext(normalizedModel)
  const modelString = has1mTag ? normalizedModel.replace(/\[1m]$/i, '') : normalizedModel

  if (isModelAlias(modelString)) {
    switch (modelString) {
      case 'opus':     return getDefaultOpusModel() + (has1mTag ? '[1m]' : '')
      case 'sonnet':   return getDefaultSonnetModel() + (has1mTag ? '[1m]' : '')
      case 'haiku':    return getDefaultHaikuModel() + (has1mTag ? '[1m]' : '')
      case 'opusplan': return getDefaultSonnetModel() + (has1mTag ? '[1m]' : '')  // 기본은 Sonnet, plan 모드에서만 Opus
      case 'best':     return getBestModel()
    }
  }
  return modelInputTrimmed  // 사용자가 직접 ID 입력
}
```

### [1m] 접미사 처리

`[1m]` 접미사는 1M context window를 요청하는 Claude Code 전용 태그다. API 전송 전에 제거한다.

```typescript
export function normalizeModelStringForAPI(model: string): string {
  return model.replace(/\[(1|2)m\]/gi, '')
  // 'claude-opus-4-6[1m]' → 'claude-opus-4-6'
}
```

### 폴백 모델 전환

529 에러가 3회 연속 발생하면 `FallbackTriggeredError`를 throw한다. `queryModel()`의 호출자가 이를 잡아 `fallbackModel`로 재시도한다.

```typescript
// withRetry.ts
export class FallbackTriggeredError extends Error {
  constructor(
    public readonly originalModel: string,
    public readonly fallbackModel: string,
  ) {
    super(`Model fallback triggered: ${originalModel} -> ${fallbackModel}`)
  }
}

// 529가 3번 쌓이면
if (consecutive529Errors >= MAX_529_RETRIES) {
  if (options.fallbackModel) {
    logEvent('tengu_api_opus_fallback_triggered', { original_model, fallback_model })
    throw new FallbackTriggeredError(options.model, options.fallbackModel)
  }
}
```

### 모델 정규화 (canonical name)

```typescript
// 'claude-3-5-haiku-20241022' → 'claude-3-5-haiku'
// 'us.anthropic.claude-3-5-haiku-20241022-v1:0' → 'claude-3-5-haiku'
export function getCanonicalName(fullModelName: ModelName): ModelShortName {
  return firstPartyNameToCanonical(resolveOverriddenModel(fullModelName))
}
```

---

## 6. 의존성 주입 (deps.ts)

```typescript
// src/query/deps.ts
export type QueryDeps = {
  callModel: typeof queryModelWithStreaming
  microcompact: typeof microcompactMessages
  autocompact: typeof autoCompactIfNeeded
  uuid: () => string
}

export function productionDeps(): QueryDeps {
  return {
    callModel: queryModelWithStreaming,
    microcompact: microcompactMessages,
    autocompact: autoCompactIfNeeded,
    uuid: randomUUID,
  }
}
```

**설계 의도:**
- `QueryParams`에 `deps?: QueryDeps`를 받아 테스트에서 fake를 직접 주입할 수 있다
- `typeof fn`으로 타입을 정의하므로 실제 구현체와 타입이 자동으로 동기화된다
- 기존 `spyOn(module, 'fn')` 방식 대비 모듈 그래프 초기화 순서 문제를 피한다

### 테스트에서 모킹하는 방법

```typescript
// 테스트 코드 예시
const fakeDeps: QueryDeps = {
  callModel: async function* () {
    yield { type: 'assistant', message: { content: [{ type: 'text', text: 'mocked' }] } }
  },
  microcompact: jest.fn().mockResolvedValue([]),
  autocompact: jest.fn().mockResolvedValue(undefined),
  uuid: () => 'fixed-uuid-for-test',
}

const result = await query({ messages, systemPrompt, ..., deps: fakeDeps })
```

### QueryConfig — 불변 설정 스냅샷

```typescript
// src/query/config.ts
export type QueryConfig = {
  sessionId: SessionId
  gates: {
    streamingToolExecution: boolean  // Statsig feature gate
    emitToolUseSummaries: boolean    // env var
    isAnt: boolean                   // USER_TYPE === 'ant'
    fastModeEnabled: boolean         // !CLAUDE_CODE_DISABLE_FAST_MODE
  }
}

export function buildQueryConfig(): QueryConfig {
  return {
    sessionId: getSessionId(),
    gates: {
      streamingToolExecution: checkStatsigFeatureGate_CACHED_MAY_BE_STALE('tengu_streaming_tool_execution2'),
      // ...
    },
  }
}
```

`query()` 진입 시 한 번만 스냅샷한다. feature gate를 매 루프에서 재확인하지 않아 성능과 일관성을 보장한다.

---

## 7. 내 프로젝트에 적용할 패턴

### 7-1. 멀티 모델 어댑터 인터페이스

```typescript
// lib/ai/types.ts
export interface ModelAdapterConfig {
  provider: 'anthropic' | 'openai' | 'bedrock' | 'vertex'
  model: string
  fallbackModel?: string
  maxRetries?: number
  timeoutMs?: number
}

export interface StreamChunk {
  type: 'text_delta' | 'tool_use_start' | 'tool_input_delta' | 'tool_use_stop' | 'message_stop'
  delta?: string
  toolName?: string
  toolInputDelta?: string
  toolUseId?: string
}

export interface ModelAdapter {
  stream(params: {
    messages: Message[]
    systemPrompt?: string
    tools?: ToolSchema[]
    signal?: AbortSignal
  }): AsyncGenerator<StreamChunk, void>
}
```

```typescript
// lib/ai/anthropic-adapter.ts
import Anthropic from '@anthropic-ai/sdk'
import type { ModelAdapter, ModelAdapterConfig, StreamChunk } from './types'

export class AnthropicAdapter implements ModelAdapter {
  private client: Anthropic
  private config: ModelAdapterConfig

  constructor(config: ModelAdapterConfig) {
    this.config = config
    this.client = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
      maxRetries: 0,  // 직접 제어
    })
  }

  async *stream({ messages, systemPrompt, tools, signal }): AsyncGenerator<StreamChunk, void> {
    // withRetry 패턴 적용
    let attempt = 0
    const maxRetries = this.config.maxRetries ?? 3

    while (attempt <= maxRetries) {
      try {
        const stream = this.client.messages.stream({
          model: this.config.model,
          max_tokens: 8096,
          messages,
          system: systemPrompt,
          tools,
        })

        for await (const event of stream) {
          const chunk = this.parseEvent(event)
          if (chunk) yield chunk
        }
        return

      } catch (error) {
        attempt++
        if (attempt > maxRetries || !this.shouldRetry(error)) throw error

        const delay = this.getRetryDelay(attempt)
        await new Promise(r => setTimeout(r, delay))
      }
    }
  }

  private getRetryDelay(attempt: number): number {
    const base = Math.min(500 * Math.pow(2, attempt - 1), 32000)
    return base + Math.random() * 0.25 * base  // 25% jitter
  }

  private shouldRetry(error: unknown): boolean {
    if (!(error instanceof Anthropic.APIError)) return false
    return [408, 409, 429, 529].includes(error.status) || error.status >= 500
  }

  private parseEvent(event: MessageStreamEvent): StreamChunk | null {
    switch (event.type) {
      case 'content_block_start':
        if (event.content_block.type === 'tool_use') {
          return { type: 'tool_use_start', toolName: event.content_block.name, toolUseId: event.content_block.id }
        }
        return null
      case 'content_block_delta':
        if (event.delta.type === 'text_delta') {
          return { type: 'text_delta', delta: event.delta.text }
        }
        if (event.delta.type === 'input_json_delta') {
          return { type: 'tool_input_delta', toolInputDelta: event.delta.partial_json }
        }
        return null
      case 'message_stop':
        return { type: 'message_stop' }
      default:
        return null
    }
  }
}
```

### 7-2. Next.js Route Handler에서 SSE로 변환

```typescript
// app/api/chat/route.ts
import { AnthropicAdapter } from '@/lib/ai/anthropic-adapter'

export async function POST(req: Request) {
  const { messages, systemPrompt } = await req.json()

  const adapter = new AnthropicAdapter({
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    fallbackModel: 'claude-haiku-4-5',
    maxRetries: 3,
  })

  const encoder = new TextEncoder()

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const chunk of adapter.stream({ messages, systemPrompt })) {
          const data = `data: ${JSON.stringify(chunk)}\n\n`
          controller.enqueue(encoder.encode(data))
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      } catch (error) {
        const errData = `data: ${JSON.stringify({ type: 'error', message: String(error) })}\n\n`
        controller.enqueue(encoder.encode(errData))
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  })
}
```

```typescript
// hooks/useChat.ts — 클라이언트에서 SSE 소비
export function useChat() {
  const [text, setText] = useState('')
  const [toolCalls, setToolCalls] = useState<ToolCall[]>([])
  const pendingToolInputs = useRef<Map<string, string>>(new Map())

  async function sendMessage(userInput: string) {
    const resp = await fetch('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ messages: [...history, { role: 'user', content: userInput }] }),
    })

    const reader = resp.body!.getReader()
    const decoder = new TextDecoder()

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      const lines = decoder.decode(value).split('\n')
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const data = line.slice(6)
        if (data === '[DONE]') break

        const chunk = JSON.parse(data)

        switch (chunk.type) {
          case 'text_delta':
            setText(prev => prev + chunk.delta)
            break
          case 'tool_use_start':
            pendingToolInputs.current.set(chunk.toolUseId, '')
            break
          case 'tool_input_delta': {
            const prev = pendingToolInputs.current.get(chunk.toolUseId) ?? ''
            pendingToolInputs.current.set(chunk.toolUseId, prev + chunk.toolInputDelta)
            break
          }
          case 'message_stop': {
            // 완성된 tool call 파싱
            for (const [id, input] of pendingToolInputs.current) {
              setToolCalls(prev => [...prev, { id, input: JSON.parse(input) }])
            }
            pendingToolInputs.current.clear()
            break
          }
        }
      }
    }
  }

  return { text, toolCalls, sendMessage }
}
```

### 7-3. 에러 핸들링 & 재시도 전략

```typescript
// lib/ai/retry.ts
export class RetryableError extends Error {
  constructor(
    public readonly originalError: unknown,
    public readonly attempt: number,
  ) {
    super(`Failed after ${attempt} attempts: ${String(originalError)}`)
  }
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: {
    maxRetries?: number
    shouldRetry?: (error: unknown) => boolean
    onRetry?: (error: unknown, attempt: number, delayMs: number) => void
  } = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3
  const shouldRetry = options.shouldRetry ?? defaultShouldRetry

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      return await fn(attempt)
    } catch (error) {
      if (attempt > maxRetries || !shouldRetry(error)) {
        throw new RetryableError(error, attempt)
      }

      const delayMs = getExponentialBackoffMs(attempt)
      options.onRetry?.(error, attempt, delayMs)
      await sleep(delayMs)
    }
  }
  throw new Error('unreachable')
}

function defaultShouldRetry(error: unknown): boolean {
  // fetch 레벨 네트워크 에러
  if (error instanceof TypeError && error.message.includes('fetch')) return true

  // HTTP 상태 코드 기반
  if (typeof (error as any)?.status === 'number') {
    const status = (error as any).status
    return [408, 429, 529].includes(status) || status >= 500
  }

  return false
}

function getExponentialBackoffMs(attempt: number): number {
  const base = Math.min(500 * Math.pow(2, attempt - 1), 32_000)
  return base + Math.random() * 0.25 * base
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
```

### 7-4. 모델별 설정 관리 구조

```typescript
// lib/ai/model-configs.ts
export type ModelTier = 'fast' | 'balanced' | 'powerful'

export interface ModelConfig {
  id: string
  displayName: string
  tier: ModelTier
  contextWindow: number
  maxOutputTokens: number
  supportsTools: boolean
  supportsThinking: boolean
  costPer1kInput: number   // USD
  costPer1kOutput: number  // USD
}

export const MODEL_CONFIGS: Record<string, ModelConfig> = {
  'claude-haiku-4-5': {
    id: 'claude-haiku-4-5-20251001',
    displayName: 'Haiku 4.5',
    tier: 'fast',
    contextWindow: 200_000,
    maxOutputTokens: 8_096,
    supportsTools: true,
    supportsThinking: false,
    costPer1kInput: 0.0008,
    costPer1kOutput: 0.004,
  },
  'claude-sonnet-4-6': {
    id: 'claude-sonnet-4-6',
    displayName: 'Sonnet 4.6',
    tier: 'balanced',
    contextWindow: 200_000,
    maxOutputTokens: 16_000,
    supportsTools: true,
    supportsThinking: true,
    costPer1kInput: 0.003,
    costPer1kOutput: 0.015,
  },
  'claude-opus-4-6': {
    id: 'claude-opus-4-6',
    displayName: 'Opus 4.6',
    tier: 'powerful',
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    supportsTools: true,
    supportsThinking: true,
    costPer1kInput: 0.015,
    costPer1kOutput: 0.075,
  },
}

// 태스크 특성에 맞는 모델 자동 선택
export function selectModel(options: {
  taskComplexity: 'simple' | 'medium' | 'complex'
  requiresTools: boolean
  requiresThinking: boolean
  budgetUSD?: number
}): ModelConfig {
  const { taskComplexity, requiresThinking, budgetUSD } = options

  if (budgetUSD !== undefined && budgetUSD < 0.001) {
    return MODEL_CONFIGS['claude-haiku-4-5']
  }

  if (requiresThinking || taskComplexity === 'complex') {
    return MODEL_CONFIGS['claude-opus-4-6']
  }

  if (taskComplexity === 'medium') {
    return MODEL_CONFIGS['claude-sonnet-4-6']
  }

  return MODEL_CONFIGS['claude-haiku-4-5']
}
```

---

## 핵심 관찰 사항

1. **raw stream 사용**: `BetaMessageStream`의 `partialParse()` O(n²) 비용을 피하기 위해 SDK의 raw `Stream<BetaRawMessageStreamEvent>`를 직접 소비한다. tool input은 문자열로 누적한 뒤 `content_block_stop`에서 JSON.parse.

2. **클라이언트 재사용 + 선택적 재생성**: `withRetry()`가 `client` 변수를 클로저로 유지하며 인증 오류 시에만 재생성한다. 매 retry마다 새 클라이언트를 만들지 않는다.

3. **message_delta의 직접 변이**: 이미 yield된 마지막 메시지를 객체 교체 없이 직접 변이한다. transcript 큐가 같은 참조를 들고 있어 교체하면 큐에서 구 값을 직렬화한다.

4. **[1m] 접미사는 Claude Code 전용 표기**: API 전송 전에 `normalizeModelStringForAPI()`로 제거한다. Next.js 프로젝트에서 비슷한 컨텍스트 윈도우 선택 UI를 만든다면 동일하게 처리해야 한다.

5. **deps.ts 패턴의 실용성**: `typeof fn`으로 타입을 파생하면 구현체 시그니처가 바뀔 때 테스트 fake가 자동으로 오류를 낸다. 6~8개 테스트 파일에서 반복되는 `spyOn` 보일러플레이트를 대체하는 실용적인 접근.
