import { z } from 'zod';

const modelConfigSchema = z.object({
  provider: z.enum(['anthropic', 'openai', 'none']),
  modelId: z.string(),
  purpose: z.string().optional(),
});

const configSchema = z.object({
  $schema: z.string().optional(),
  version: z.string(),
  models: z.record(z.string(), modelConfigSchema),
  apiKeys: z.record(z.string(), z.string()),
  review: z.object({
    blockOnFailure: z.boolean().default(true),
    severityThreshold: z.enum(['error', 'warning', 'info']).default('warning'),
    maxTokensPerReview: z.number().int().positive().default(8000),
  }),
  pr: z.object({
    draft: z.boolean().default(true),
    platform: z.enum(['github', 'gitlab']).default('github'),
    labels: z.array(z.string()).default([]),
  }),
});

export type BlueCodeConfig = z.infer<typeof configSchema>;
export { configSchema };

export const defaultConfig: BlueCodeConfig = {
  $schema: 'https://bluecode.dev/schemas/config-v1.json',
  version: '1.0.0',
  models: {
    'diff-analyzer': {
      provider: 'anthropic',
      modelId: 'claude-haiku-4-5-20251001',
      purpose: '빠르고 저렴한 diff 요약',
    },
    'code-reviewer': {
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-6',
      purpose: '정확한 코드 리뷰',
    },
    'pr-writer': {
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-6',
      purpose: '자연스러운 PR 작성',
    },
    'rag-retriever': {
      provider: 'none',
      modelId: 'fuse.js',
      purpose: '로컬 텍스트 검색 (AI 모델 불필요)',
    },
  },
  apiKeys: {
    anthropic: '${ANTHROPIC_API_KEY}',
    openai: '${OPENAI_API_KEY}',
  },
  review: {
    blockOnFailure: true,
    severityThreshold: 'warning',
    maxTokensPerReview: 8000,
  },
  pr: {
    draft: true,
    platform: 'github',
    labels: ['ai-reviewed'],
  },
};

export const configJsonTemplate = JSON.stringify(defaultConfig, null, 2);
