import { z } from 'zod';
import { taskTokenUsageSchema, type TaskTokenUsage } from '../swarm/types.js';
import { tokenUsageSchema, type TokenUsage } from '../models/types.js';

// ─── Agent Definition ────────────────────────────────────────────────────────

/** 에이전트 출처 — 신뢰 레벨 관리에 활용 */
export const agentSourceSchema = z.enum(['built-in', 'user', 'workspace']);
export type AgentSource = z.infer<typeof agentSourceSchema>;

/** 에이전트 정의 — Zod 검증 가능한 순수 데이터 (메서드 없음) */
export const agentDefinitionSchema = z.object({
  agentId: z.string(),
  name: z.string(),
  description: z.string(),
  /** 코디네이터가 라우팅 판단에 사용하는 설명 */
  whenToUse: z.string(),
  /** config.json models 섹션의 키 참조 (에이전트별 모델 분리) */
  modelConfigKey: z.string(),
  systemPrompt: z.string(),
  /**
   * NOTE: 아키텍처 문서에서는 getSystemPrompt: (ctx: NodeContext) => string 함수형 정의를 제안하지만,
   * Zod 스키마는 함수를 직접 직렬화할 수 없으므로 현재는 정적 문자열로 정의합니다.
   * 동적 프롬프트가 필요한 경우 런타임에 이 문자열을 기반으로 처리해야 합니다.
   */
  source: agentSourceSchema,
  /** 도구 허용 목록 — '*'는 전체 허용 */
  tools: z.array(z.string()).optional(),
  /** 도구 거부 목록 — allowlist보다 우선 */
  disallowedTools: z.array(z.string()).optional(),
  background: z.boolean().default(false),
  maxRetries: z.number().int().nonnegative().default(0),
});
export type AgentDefinition = z.infer<typeof agentDefinitionSchema>;

// ─── Agent Result ────────────────────────────────────────────────────────────

/** 에이전트 실행 결과 — task-notification의 구조화된 응답 */
export const agentResultSchema = z.object({
  status: z.enum(['completed', 'failed']),
  output: z.unknown(),
  error: z.string().optional(),
  tokenUsage: tokenUsageSchema, // Changed from taskTokenUsageSchema
  /** 벽시계 실행 시간 (ms) */
  durationMs: z.number().int().nonnegative(),
});
export type AgentResult = z.infer<typeof agentResultSchema>;

// ─── Agent Handler (Runtime Interface) ───────────────────────────────────────

/** 에이전트 실행 컨텍스트 — execute()에 주입되는 런타임 정보 */
export interface AgentContext {
  readonly workflowRunId?: string;
  readonly signal?: AbortSignal;
  readonly previousResults?: Record<string, unknown>;
}

/** 런타임 에이전트 핸들러 — AgentDefinition(데이터)과 execute(행동)를 결합 */
export interface AgentHandler {
  readonly definition: AgentDefinition;
  execute(input: unknown, context?: AgentContext): Promise<AgentResult>;
}

// ─── Re-exports ──────────────────────────────────────────────────────────────

export type { TaskTokenUsage, TokenUsage };
