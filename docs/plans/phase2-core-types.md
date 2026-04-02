# Plan: Phase 2 Core Type System

**Status**: 🟡 In Progress
**Created**: 2026-04-02
**Updated**: 2026-04-02
**Phase**: 2 — Swarm Engine + Task State Machine

## Goal

`packages/core/src/`에 BlueCode의 핵심 타입 시스템을 설계하고 구현한다.
분석 문서(01-coordinator, 02-task-system, 03-swarm, 06-architecture-synthesis)에서 추출한 패턴을 기반으로,
Zod 스키마 + TypeScript 타입을 정의하여 런타임 검증과 타입 안전성을 동시에 확보한다.

## Requirements

- 모든 외부 데이터(config JSON, 워크플로우 JSON, API 응답)는 Zod로 경계 파싱
- `z.infer<>`로 타입을 유도하여 스키마-타입 단일 소스 유지 (DRY)
- 상태 머신(TaskStatus)에 가드 조건 + 터미널 상태 보호 헬퍼 포함
- 워크플로우는 DAG(방향 비순환 그래프) 구조: 노드 + 엣지 + 조건부 실행
- 토큰 추적은 Anthropic 캐시 토큰까지 포함 (다른 프로바이더는 0 기본값)
- 예산 정책(TokenBudget)으로 자동 모델 다운그레이드 지원

## Architecture Impact

- **Layers affected**: Types (pure types + Zod schemas)
- **New packages**: 없음 — 기존 `@bluecode/core` 내부 타입 확장
- **Breaking changes**: 기존 stub 타입 대체 → 의존 파일(mailbox, task-runner, agent-runner, coordinator, adapter, token-tracker, agent stubs) 모두 업데이트
- **Schema changes**: 없음 (DB 없음, 파일 기반)

## Design Decisions

### 1. SwarmMessage — 에이전트 간 메시지 (swarm/types.ts)

```
분석 근거: 01-coordinator.md의 task-notification XML, 03-swarm.md의 TeammateMessage, PRD의 SwarmMessage
```

| 필드 | 타입 | 설계 이유 |
|------|------|-----------|
| `id` | `string` | nanoid 기반 고유 식별자 |
| `from` | `string` | 발신 에이전트 ID |
| `to` | `string` | 수신 에이전트 ID, `*`는 브로드캐스트 |
| `type` | `MessageType` | `task_result \| task_request \| context \| feedback \| shutdown` — 메시지 목적 판별 |
| `payload` | `unknown` | 소비자가 type별로 narrowing — Swarm 레이어는 라우팅만 담당 |
| `correlationId` | `string?` | 요청-응답 추적 (coordinator → agent → coordinator 왕복) |
| `timestamp` | `number` | Unix ms, 메시지 순서 보장 |

### 2. Task / TaskStatus — 태스크 상태 머신 (swarm/types.ts)

```
분석 근거: 02-task-system.md의 TaskStateBase + TaskStatus, updateTaskState() 가드 패턴
```

**TaskStatus**: `pending → running → completed | failed | killed`
- Claude Code에서 `killed`를 추가한 이유: 외부 강제 종료와 내부 에러 실패를 구분
- `isTerminalTaskStatus()` 헬퍼: completed/failed/killed에서 다른 상태로의 전환 방지

**Task 추가 필드**:
| 필드 | 설계 이유 |
|------|-----------|
| `agentId` | 어떤 에이전트의 태스크인지 추적 |
| `workflowRunId?` | 워크플로우 실행 인스턴스에 링크 |
| `tokenUsage?` | 태스크 레벨 비용 추적 |
| `dependsOn` | DAG 의존성 (선행 태스크 완료 대기) |
| `startedAt? / completedAt?` | 시작/종료 분리 (pending에서 바로 createdAt, running 진입 시 startedAt) |

### 3. WorkflowConfig / WorkflowNode / WorkflowEdge — 워크플로우 그래프 (swarm/types.ts)

```
분석 근거: PRD의 review-flow.json 구조, 06-architecture-synthesis.md의 NodeDefinition + WorkflowEdge
```

**WorkflowNode** = review-flow.json의 `steps[i]` 구조를 정형화:
- `input.source`: 이전 노드 출력 키 또는 외부 소스(`git-diff`)
- `dependsOn`: 선행 노드 ID 배열 (DAG 형성)
- `condition?`: 조건부 실행 (`{ field: 'review-result.passed', equals: true }`)

**WorkflowEdge** = 명시적 노드 간 연결 (dependsOn에서 유도 가능하지만 조건부 분기 시 별도 정의 필요)

**WorkflowConfig** = 최상위 워크플로우:
- `trigger`: 실행 시점 (`pre-push | pre-commit | manual`)
- `nodes` + `edges`: DAG 정의
- `onFailure`: 실패 시 행동 (`block | warn | continue`)
- `timeout`: 전체 워크플로우 타임아웃 (초)

### 4. AgentDefinition — 에이전트 정의 (agents/types.ts)

```
분석 근거: 01-coordinator.md의 BuiltInAgentDefinition, 06-architecture-synthesis.md의 NodeDefinition
```

순수 데이터 타입 (Zod 검증 가능, JSON 직렬화 가능). 런타임 `execute()` 메서드는 별도 `AgentHandler` 인터페이스로 분리.

| 필드 | 설계 이유 |
|------|-----------|
| `agentId` | 워크플로우 노드에서 참조하는 고유 식별자 |
| `whenToUse` | 코디네이터가 라우팅 판단에 사용 (01-coordinator.md 패턴) |
| `modelConfigKey` | config.json의 models 키 참조 (에이전트별 모델 분리) |
| `systemPrompt` | 시스템 프롬프트 템플릿 |
| `source` | `built-in \| user \| workspace` — 신뢰 레벨 관리 |
| `tools? / disallowedTools?` | 최소 권한 원칙 (01-coordinator.md 패턴) |

### 5. AgentResult — 에이전트 실행 결과 (agents/types.ts)

```
분석 근거: 02-task-system.md의 AgentToolResult, 01-coordinator.md의 task-notification
```

| 필드 | 설계 이유 |
|------|-----------|
| `status` | `completed \| failed` — 에이전트 레벨 성공/실패 |
| `output` | 구조화 또는 텍스트 결과 |
| `tokenUsage` | 에이전트 실행의 총 토큰 소비 |
| `durationMs` | 벽시계 실행 시간 (성능 모니터링) |

### 6. ModelProvider / ModelConfig — 모델 설정 (models/types.ts)

```
분석 근거: 05-model-adapter.md, PRD config.json의 models 섹션
```

**ModelProvider**: `anthropic | openai | none`
- `none`: fuse.js 같은 비-LLM 도구용 (PRD config.json의 rag-retriever)

**ModelConfig**: API 키 제외 (런타임에 환경변수로 주입)
- `fallbackModelId?`: 429/529 에러 시 자동 전환 (05-model-adapter.md의 withRetry 패턴)

### 7. TokenUsage / TokenBudget — 토큰 추적 (models/types.ts)

```
분석 근거: 04-token-management.md의 StoredCostState, 06-architecture-synthesis.md의 BudgetPolicy
```

**TokenUsage**: Anthropic 캐시 토큰 포함
- `cacheReadInputTokens / cacheCreationInputTokens`: Anthropic 전용, 다른 프로바이더는 0

**TokenBudget**: Claude Code에 없는 BlueCode 고유 기능
- `softLimitUsd`: 초과 시 경고 + 모델 다운그레이드
- `hardLimitUsd`: 초과 시 실행 차단
- `modelFallbackChain`: 순서대로 더 저렴한 모델로 전환

## Implementation Steps

1. `packages/core/src/swarm/types.ts` — Zod 스키마 + 타입 + 헬퍼 함수 작성
2. `packages/core/src/agents/types.ts` — AgentDefinition + AgentResult + AgentHandler 작성
3. `packages/core/src/models/types.ts` — ModelConfig 확장 + TokenUsage/TokenBudget 작성
4. 의존 파일 업데이트: mailbox.ts, task-runner.ts, agent-runner.ts, coordinator.ts
5. 의존 파일 업데이트: adapter.ts, token-tracker.ts
6. 에이전트 스텁 업데이트: diff-analyzer.ts, code-reviewer.ts, rag-retriever.ts, pr-writer.ts
7. `pnpm typecheck && pnpm build && pnpm test` 통과 확인

## Test Strategy

- Unit tests: 각 Zod 스키마의 유효/무효 입력 파싱 테스트
- Unit tests: `isTerminalTaskStatus()` 헬퍼 동작 확인
- Structural tests: 타입 파일 간 순환 의존성 없음 확인
- Integration: `pnpm build`로 tsup 번들 정상 생성 확인

## Open Questions

- (없음 — 분석 문서에서 충분한 설계 근거 확보)

## Decision Log

| Date | Decision | Reasoning |
|------|----------|-----------|
| 2026-04-02 | `AgentDefinition`을 순수 데이터 타입으로 분리, `execute()` 메서드는 `AgentHandler` 인터페이스로 | Types 레이어 원칙: pure types + Zod schemas, 행동 없음 |
| 2026-04-02 | `Task.tokenUsage`를 인라인 객체가 아닌 별도 스키마로 | models/types.ts의 TokenUsage와 재사용성 확보 |
| 2026-04-02 | WorkflowConfig에 `nodes` + `edges` 이중 구조 | `dependsOn`으로 기본 DAG, `edges`로 조건부 분기 확장 |
| 2026-04-02 | ModelConfig에서 API 키 제거 | 보안: 환경변수로만 주입, config.json에 평문 저장 방지 |
| 2026-04-02 | `killed` 상태 추가 | 02-task-system.md: 외부 강제 종료와 내부 에러 실패를 구분 |
| 2026-04-02 | TokenUsage에 캐시 토큰 필드 포함 (기본값 0) | Anthropic 프롬프트 캐싱 비용 정확한 추적, 다른 프로바이더는 0으로 안전 |
