import { z } from 'zod';

// ─── Model Provider ──────────────────────────────────────────────────────────

/** none = fuse.js 같은 비-LLM 도구 (PRD config.json의 rag-retriever) */
export const modelProviderSchema = z.enum(['anthropic', 'openai', 'google', 'none']);
export type ModelProvider = z.infer<typeof modelProviderSchema>;

// ─── Token Budget ────────────────────────────────────────────────────────────

/** 비용 예산 정책 — Claude Code에 없는 BlueCode 고유 기능 */
export const tokenBudgetSchema = z.object({
  /** 초과 시 경고 + 모델 자동 다운그레이드 */
  softLimitUSD: z.number().positive(),
  /** 초과 시 실행 차단 */
  hardLimitUSD: z.number().positive(),
  /** 워크플로우 단일 실행 한도 (미설정 시 hardLimit 적용) */
  perRunLimitUSD: z.number().positive().optional(),
  /** 비용 초과 시 순서대로 전환할 모델 ID 목록 */
  modelFallbackChain: z.array(z.string()).default([]),
});
export type TokenBudget = z.infer<typeof tokenBudgetSchema>;

// ─── Model Config ────────────────────────────────────────────────────────────

/** 모델 설정 — API 키는 포함하지 않음 (환경변수로 런타임 주입) */
export const modelConfigSchema = z.object({
  provider: modelProviderSchema,
  modelId: z.string(),
  /** 이 모델의 용도 설명 (사람이 읽는 메모) */
  purpose: z.string().optional(),
  maxTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  /** 429/529 에러 시 자동 전환할 모델 ID */
  fallbackModelId: z.string().optional(),
  /** API 호출 재시도 횟수 */
  maxRetries: z.number().int().nonnegative().optional(),
  /** API 호출 타임아웃 (ms) */
  timeoutMs: z.number().int().positive().optional(),
  /** 이 모델에 적용할 예산 정책 */
  budgetPolicy: tokenBudgetSchema.optional(),
});
export type ModelConfig = z.infer<typeof modelConfigSchema>;

// ─── Token Usage ─────────────────────────────────────────────────────────────

/** API 호출 단위 토큰 사용량 — Anthropic 캐시 토큰 포함 */
export const tokenUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  /** Anthropic 프롬프트 캐싱 — 다른 프로바이더는 0 */
  cache_read_input_tokens: z.number().int().nonnegative().default(0),
  /** Anthropic 프롬프트 캐싱 — 다른 프로바이더는 0 */
  cache_creation_input_tokens: z.number().int().nonnegative().default(0),
  /** 웹 검색 요청 횟수 (검색 도구 사용 시) */
  web_search_requests: z.number().int().nonnegative().default(0).optional(),
});
export type TokenUsage = z.infer<typeof tokenUsageSchema>;
