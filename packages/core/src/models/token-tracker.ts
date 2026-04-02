import type { TokenUsage } from './types.js';

const COST_PER_1K: Record<string, { input: number; output: number }> = {
  'claude-sonnet-4-6': { input: 0.003, output: 0.015 },
  'claude-haiku-4-5-20251001': { input: 0.0008, output: 0.004 },
  'gpt-4o': { input: 0.0025, output: 0.01 },
  'gpt-4o-mini': { input: 0.00015, output: 0.0006 },
};

export function calculateCost(
  model: string,
  input_tokens: number,
  output_tokens: number,
  cache_read_input_tokens = 0,
  cache_creation_input_tokens = 0,
  web_search_requests = 0,
): TokenUsage {
  const rates = COST_PER_1K[model] ?? { input: 0, output: 0 };
  const inputCost = (input_tokens / 1000) * rates.input;
  const outputCost = (output_tokens / 1000) * rates.output;
  const cacheReadCost = (cache_read_input_tokens / 1000) * rates.input * 0.1;
  const cacheCreationCost = (cache_creation_input_tokens / 1000) * rates.input * 1.25;

  return {
    input_tokens,
    output_tokens,
    cache_read_input_tokens,
    cache_creation_input_tokens,
    web_search_requests,
  };
}
