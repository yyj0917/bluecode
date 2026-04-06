import { z } from 'zod';
import { reviewResultSchema } from '../agents/types.js';
import { tokenUsageSchema } from '../models/types.js';
import { workflowConfigSchema } from '../swarm/types.js';

export const executionTaskSnapshotSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'killed', 'skipped']),
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
  output: z.unknown().optional(),
  error: z.string().optional(),
});

export const executionSnapshotSchema = z.object({
  id: z.string(),
  workflow: workflowConfigSchema,
  tasks: z.array(executionTaskSnapshotSchema),
  /** 노드 ID -> 태스크 ID 매핑 */
  nodeTaskMap: z.record(z.string(), z.string()).default({}),
  tokenUsage: z.object({
    byAgent: z.record(z.string(), tokenUsageSchema),
    total: tokenUsageSchema,
  }),
  reviewResult: reviewResultSchema.optional(),
  timestamp: z.number(),
});

export type ExecutionTaskSnapshot = z.infer<typeof executionTaskSnapshotSchema>;
export type ExecutionSnapshot = z.infer<typeof executionSnapshotSchema>;
