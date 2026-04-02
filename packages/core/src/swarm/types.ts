import { z } from 'zod';

// ─── Message Types ───────────────────────────────────────────────────────────

/** 메시지 목적 판별자 — Mailbox는 라우팅만, 소비자가 payload를 type별로 narrowing */
export const messageTypeSchema = z.enum([
  'task_result',
  'task_request',
  'context',
  'feedback',
  'shutdown',
]);
export type MessageType = z.infer<typeof messageTypeSchema>;

/** 에이전트 간 비동기 메시지 — Mailbox 큐의 단위 요소 */
export const swarmMessageSchema = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  type: messageTypeSchema,
  payload: z.unknown(),
  /** 요청-응답 쌍 추적 (coordinator → agent → coordinator 왕복) */
  correlationId: z.string().optional(),
  timestamp: z.number(),
});
export type SwarmMessage = z.infer<typeof swarmMessageSchema>;

// ─── Task State Machine ──────────────────────────────────────────────────────

/** pending → running → completed | failed | killed (터미널 3종) */
export const taskStatusSchema = z.enum(['pending', 'running', 'completed', 'failed', 'killed']);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/** 터미널 상태 여부 — 이 상태에서는 다른 상태로 전환 금지 */
export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'killed';
}

/** 태스크 레벨 토큰 소비 집계 */
export const taskTokenUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
});
export type TaskTokenUsage = z.infer<typeof taskTokenUsageSchema>;

/**
 * 에이전트 실행 단위 — 상태 머신 + DAG 의존성 + 토큰 추적
 * NOTE: 이 Task 타입은 워크플로우 정의 내의 태스크 또는 에이전트 간 메시징을 위한 것입니다.
 * 런타임 시의 상세한 에이전트 상태(AgentTaskState)는 lib/tasks/types.ts에서 정의될 예정입니다.
 */
export const taskSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  /** 워크플로우 실행 인스턴스 연결 (standalone 태스크는 미설정) */
  workflowRunId: z.string().optional(),
  status: taskStatusSchema,
  description: z.string(),
  input: z.unknown(),
  output: z.unknown().optional(),
  error: z.string().optional(),
  tokenUsage: taskTokenUsageSchema.optional(),
  /** 선행 태스크 ID — DAG 기반 실행 순서 결정 */
  dependsOn: z.array(z.string()).default([]),
  createdAt: z.number(),
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
});
export type Task = z.infer<typeof taskSchema>;

// ─── Workflow Graph ──────────────────────────────────────────────────────────

/** 조건부 실행 — dot-path 필드 참조로 이전 노드 결과를 평가 */
export const workflowConditionSchema = z.object({
  field: z.string(),
  equals: z.unknown(),
});
export type WorkflowCondition = z.infer<typeof workflowConditionSchema>;

/** 노드 입력 매핑 — 이전 노드 출력 키 또는 외부 소스(git-diff 등) 참조 */
export const workflowInputSchema = z.object({
  source: z.union([z.string(), z.array(z.string())]),
  options: z.record(z.string(), z.unknown()).optional(),
});
export type WorkflowInput = z.infer<typeof workflowInputSchema>;

/**
 * 워크플로우 DAG의 노드 — review-flow.json steps[i] 구조를 정형화
 * NOTE: 이 타입은 워크플로우 구성의 노드를 정의하며, 아키텍처 문서의 NodeDefinition(에이전트 행동 정의)과는 다릅니다.
 * NodeDefinition은 런타임에 에이전트의 실제 행동을 정의하는 데 사용될 것입니다.
 */
export const workflowNodeSchema = z.object({
  id: z.string(),
  /** AgentDefinition.agentId 참조 */
  agent: z.string(),
  description: z.string(),
  input: workflowInputSchema,
  /** 다운스트림 노드가 참조할 출력 키 이름 */
  output: z.string(),
  dependsOn: z.array(z.string()).default([]),
  condition: workflowConditionSchema.optional(),
});
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;

/** 노드 간 명시적 연결 — dependsOn에서 유도되지 않는 조건부 분기용 */
export const workflowEdgeSchema = z.object({
  source: z.string(),
  target: z.string(),
  condition: workflowConditionSchema.optional(),
});
export type WorkflowEdge = z.infer<typeof workflowEdgeSchema>;

/** 워크플로우 실패 시 행동 정의 */
export const workflowOnFailureSchema = z.object({
  action: z.enum(['block', 'warn', 'continue']),
  notify: z.enum(['terminal', 'webhook', 'none']).default('terminal'),
});
export type WorkflowOnFailure = z.infer<typeof workflowOnFailureSchema>;

/** 워크플로우 최상위 정의 — .bluecode/workflows/*.json 파일 스키마 */
export const workflowConfigSchema = z.object({
  $schema: z.string().optional(),
  name: z.string(),
  version: z.string(),
  description: z.string(),
  trigger: z.enum(['pre-push', 'pre-commit', 'manual']),
  nodes: z.array(workflowNodeSchema),
  edges: z.array(workflowEdgeSchema).default([]),
  onFailure: workflowOnFailureSchema,
  /** 전체 워크플로우 타임아웃 (초) */
  timeout: z.number().int().positive(),
});
export type WorkflowConfig = z.infer<typeof workflowConfigSchema>;
