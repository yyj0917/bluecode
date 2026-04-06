import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

// ─── Schema ───────────────────────────────────────────────────────────────────

export const blueCodeConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.string(),
  models: z.record(
    z.string(),
    z.object({
      provider: z.enum(['anthropic', 'openai', 'none']),
      modelId: z.string(),
      purpose: z.string().optional(),
    }),
  ),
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

export type BlueCodeConfig = z.infer<typeof blueCodeConfigSchema>;

// ─── Custom Error ─────────────────────────────────────────────────────────────

export class ConfigError extends Error {
  constructor(
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * .bluecode/config.json을 읽고, 환경변수를 치환하고, Zod 검증을 수행.
 *
 * @param cwd - 프로젝트 루트 경로 (기본값: process.cwd())
 * @returns 검증된 BlueCodeConfig
 * @throws ConfigError — 파일 없음, 파싱 실패, 검증 실패
 */
export function loadConfig(cwd: string = process.cwd()): BlueCodeConfig {
  const configPath = join(cwd, '.bluecode', 'config.json');

  if (!existsSync(configPath)) {
    throw new ConfigError(
      '.bluecode/config.json을 찾을 수 없습니다.',
      'bluecode init을 먼저 실행하세요.',
    );
  }

  let raw: unknown;
  try {
    const text = readFileSync(configPath, 'utf-8');
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(
      `config.json 파싱 실패: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const result = blueCodeConfigSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new ConfigError(
      `config.json 검증 실패:\n${issues}`,
      '스키마 문서를 참조하세요: https://bluecode.dev/schemas/config-v1.json',
    );
  }

  const config = result.data;
  config.apiKeys = resolveEnvVars(config.apiKeys);

  return config;
}

/**
 * apiKeys 값에서 ${ENV_VAR} 패턴을 실제 환경변수 값으로 치환.
 *
 * 규칙:
 * 1. "${VAR_NAME}" → process.env[VAR_NAME] (존재하면 치환)
 * 2. "${VAR_NAME}" → 환경변수 없으면 원본 유지 (validateApiKeys에서 감지)
 * 3. 일반 문자열 → 그대로 유지 (직접 입력된 토큰)
 */
export function resolveEnvVars(apiKeys: Record<string, string>): Record<string, string> {
  const resolved: Record<string, string> = {};
  const envPattern = /^\$\{(.+)\}$/;

  for (const [key, value] of Object.entries(apiKeys)) {
    const match = envPattern.exec(value);
    if (match) {
      const envName = match[1]!;
      resolved[key] = process.env[envName] ?? value;
    } else {
      resolved[key] = value;
    }
  }

  return resolved;
}

/**
 * API 키가 유효한지 확인.
 *
 * 무효 조건:
 * - 빈 문자열
 * - 미치환 환경변수 패턴 (${...} 포함)
 *
 * @returns 유효하지 않은 provider 목록 (빈 배열이면 모두 유효)
 */
export function validateApiKeys(config: BlueCodeConfig): string[] {
  const invalid: string[] = [];
  const placeholderPattern = /^\$\{.+\}$/;

  const usedProviders = new Set(
    Object.values(config.models)
      .filter((m) => m.provider !== 'none')
      .map((m) => m.provider),
  );

  for (const provider of usedProviders) {
    const key = config.apiKeys[provider];
    if (!key || key.trim().length === 0 || placeholderPattern.test(key)) {
      invalid.push(provider);
    }
  }

  return invalid;
}
