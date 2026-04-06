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

// ─── Diff Types ───────────────────────────────────────────────────────────────

/** diff 파일의 변경 상태 */
export const diffFileStatusSchema = z.enum(['added', 'modified', 'deleted', 'renamed', 'binary']);
export type DiffFileStatus = z.infer<typeof diffFileStatusSchema>;

/** unified diff의 단일 hunk (@@ ... @@) */
export const diffHunkSchema = z.object({
  /** 원본 파일 시작 줄 */
  oldStart: z.number().int().nonnegative(),
  /** 원본 파일 줄 수 */
  oldLines: z.number().int().nonnegative(),
  /** 새 파일 시작 줄 */
  newStart: z.number().int().nonnegative(),
  /** 새 파일 줄 수 */
  newLines: z.number().int().nonnegative(),
  /** 헝크 헤더 뒤의 컨텍스트 텍스트 (@@ ... @@ <여기>) */
  header: z.string(),
  /** 헝크 전체 텍스트 (+/- 줄 포함) */
  content: z.string(),
  /** 이 헝크의 추가 줄 수 */
  additions: z.number().int().nonnegative(),
  /** 이 헝크의 삭제 줄 수 */
  deletions: z.number().int().nonnegative(),
});
export type DiffHunk = z.infer<typeof diffHunkSchema>;

/** parseDiff()의 반환 단위 — 파일 하나의 diff 정보 */
export const diffFileSchema = z.object({
  /** 파일 경로 (b/ 기준) */
  filePath: z.string(),
  /** 변경 상태 */
  status: diffFileStatusSchema,
  /** 이 파일의 hunk 목록 */
  hunks: z.array(diffHunkSchema),
  /** 총 추가 줄 수 */
  additions: z.number().int().nonnegative(),
  /** 총 삭제 줄 수 */
  deletions: z.number().int().nonnegative(),
});
export type DiffFile = z.infer<typeof diffFileSchema>;

// ─── Review Types ────────────────────────────────────────────────────────────

/**
 * 리뷰 에이전트에 전달하는 파일 diff 요약.
 * 기존 DiffFile(파싱된 상세 구조)과 구분하기 위해 ReviewDiffFile로 명명.
 * additions/deletions는 추가·삭제된 라인 텍스트, raw는 원본 unified diff.
 */
export const reviewDiffFileSchema = z.object({
  path: z.string(),
  additions: z.string(),
  deletions: z.string(),
  raw: z.string(),
});
export type ReviewDiffFile = z.infer<typeof reviewDiffFileSchema>;

/** 리뷰 피드백 단건 */
export const reviewFeedbackSchema = z.object({
  file: z.string(),
  line: z.number().int().positive().optional(),
  severity: z.enum(['error', 'warning', 'info']),
  message: z.string(),
  suggestion: z.string().optional(),
});
export type ReviewFeedback = z.infer<typeof reviewFeedbackSchema>;

/**
 * 리뷰 에이전트의 최종 출력 — AI 응답을 Zod로 파싱·검증.
 * approved: true면 승인, false면 변경 요청.
 */
export const reviewResultSchema = z.object({
  approved: z.boolean(),
  summary: z.string(),
  feedbacks: z.array(reviewFeedbackSchema).default([]),
});
export type ReviewResult = z.infer<typeof reviewResultSchema>;

/** PR 생성에 필요한 제목과 본문 */
export const prContentSchema = z.object({
  title: z.string(),
  body: z.string(),
});
export type PRContent = z.infer<typeof prContentSchema>;

// ─── Re-exports ──────────────────────────────────────────────────────────────

export type { TaskTokenUsage, TokenUsage };
