import { generate } from '../models/adapter.js';
import type { AgentDefinition, AgentResult, AgentHandler, AgentContext } from '../agents/types.js';
import type { ModelConfig, TokenUsage } from '../models/types.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const ZERO_USAGE: TokenUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

// ─── Deps ─────────────────────────────────────────────────────────────────────

export interface AgentRunnerDeps {
  /** config.json models 섹션에서 키로 ModelConfig를 조회 */
  resolveModelConfig: (key: string) => ModelConfig;
}

// ─── Prompt Builder ───────────────────────────────────────────────────────────

/**
 * 이전 에이전트 결과 + 현재 입력을 조합하여 자급자족 프롬프트 생성.
 * 01-coordinator.md §3 "에이전트에게 넘기는 컨텍스트" 패턴 구현.
 */
function buildPrompt(input: unknown, previousResults?: Record<string, unknown>): string {
  const parts: string[] = [];

  if (previousResults) {
    for (const [key, value] of Object.entries(previousResults)) {
      parts.push(`[${key}의 결과]\n${JSON.stringify(value)}`);
    }
  }

  parts.push(typeof input === 'string' ? input : JSON.stringify(input));

  return parts.join('\n\n---\n\n');
}

// ─── Factory ──────────────────────────────────────────────────────────────────

/** AgentDefinition → AgentHandler 변환 — 범용 AI 호출 핸들러 생성 */
export function createAgentHandler(
  definition: AgentDefinition,
  deps: AgentRunnerDeps,
): AgentHandler {
  return {
    definition,

    async execute(input: unknown, context?: AgentContext): Promise<AgentResult> {
      const startedAt = Date.now();

      // resolveModelConfig 실패 시 즉시 failed 반환
      let modelConfig: ModelConfig;
      try {
        modelConfig = deps.resolveModelConfig(definition.modelConfigKey);
      } catch (err) {
        return {
          status: 'failed',
          output: null,
          error: err instanceof Error ? err.message : String(err),
          tokenUsage: ZERO_USAGE,
          durationMs: Date.now() - startedAt,
        };
      }

      const prompt = buildPrompt(input, context?.previousResults);

      try {
        const result = await generate(modelConfig, prompt, {
          system: definition.systemPrompt,
          signal: context?.signal,
        });

        return {
          status: 'completed',
          output: result.text,
          tokenUsage: result.tokenUsage,
          durationMs: Date.now() - startedAt,
        };
      } catch (err) {
        return {
          status: 'failed',
          output: null,
          error: err instanceof Error ? err.message : String(err),
          tokenUsage: ZERO_USAGE,
          durationMs: Date.now() - startedAt,
        };
      }
    },
  };
}
