import { generateText, streamText } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { ModelConfig, TokenUsage } from './types.js';

export interface GenerateResult {
  text: string;
  tokenUsage: TokenUsage;
}

export interface GenerateOptions {
  signal?: AbortSignal;
  /** 시스템 프롬프트 (에이전트별로 다름) */
  system?: string;
}

function getProvider(config: ModelConfig) {
  if (config.provider === 'anthropic') return createAnthropic()(config.modelId);
  if (config.provider === 'openai') return createOpenAI()(config.modelId);
  if (config.provider === 'google') return createGoogleGenerativeAI()(config.modelId);
  throw new Error(`Unsupported provider: ${config.provider}`);
}

function getRetryDelay(attempt: number): number {
  const base = Math.min(500 * Math.pow(2, attempt - 1), 32_000);
  const jitter = Math.random() * 0.25 * base;
  return base + jitter;
}

function shouldRetry(err: unknown): boolean {
  if (err instanceof TypeError) return true; // fetch failure / network timeout
  if (err !== null && typeof err === 'object' && 'status' in err) {
    const status = (err as { status: number }).status;
    return [408, 429, 529].includes(status) || status >= 500;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 재시도 포함 텍스트 생성 — 토큰 사용량을 함께 반환 */
export async function generate(
  config: ModelConfig,
  prompt: string,
  options?: GenerateOptions,
): Promise<GenerateResult> {
  if (config.provider === 'none') {
    throw new Error('Cannot generate text with provider "none"');
  }

  const maxRetries = config.maxRetries ?? 2;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      const result = await generateText({
        model: getProvider(config),
        prompt,
        system: options?.system,
        maxTokens: config.maxTokens,
        temperature: config.temperature,
        abortSignal: options?.signal,
      });

      return {
        text: result.text,
        tokenUsage: {
          input_tokens: result.usage.promptTokens,
          output_tokens: result.usage.completionTokens,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      };
    } catch (err) {
      if (options?.signal?.aborted) throw err;

      lastError = err;
      if (attempt > maxRetries || !shouldRetry(err)) throw err;

      await sleep(getRetryDelay(attempt));
    }
  }

  throw lastError;
}

/** 스트리밍 텍스트 생성 (향후 UI 실시간 표시용) */
export function stream(
  config: ModelConfig,
  prompt: string,
  options?: GenerateOptions,
): ReturnType<typeof streamText> {
  if (config.provider === 'none') {
    throw new Error('Cannot stream text with provider "none"');
  }
  return streamText({
    model: getProvider(config),
    prompt,
    system: options?.system,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    abortSignal: options?.signal,
  });
}
