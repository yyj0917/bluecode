import { generate } from '../models/adapter.js';
import type { AgentHandler, AgentResult, AgentDefinition, AgentContext } from './types.js';
import type { AgentRunnerDeps } from '../swarm/agentRunner.js';
import type { TokenUsage } from '../models/types.js';

const ZERO_USAGE: TokenUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

const DIFF_ANALYZER_SYSTEM_PROMPT = `\
당신은 Git Diff 분석 전문가입니다.

## 역할
제공된 git diff를 분석하여 변경 내용의 요약을 제공합니다. 이 요약은 후속 단계인 RAG 검색(규칙 찾기)의 쿼리로 사용됩니다.

## 출력 형식
반드시 아래 JSON 형식을 따르는 유효한 JSON만 출력하세요.

\`\`\`json
{
  "summary": "전반적인 변경 사항 요약 (1-2문장)",
  "changes": [
    { "file": "파일명", "intent": "변경 의도 요약" }
  ]
}
\`\`\`
`;

const definition: AgentDefinition = {
  agentId: 'diff-analyzer',
  name: 'diff-analyzer',
  description: 'Git diff를 분석하여 변경 의도 요약을 생성',
  whenToUse: '코드 변경 사항을 요약하여 RAG 검색이나 리뷰어에게 전달해야 할 때',
  modelConfigKey: 'diff-analyzer',
  systemPrompt: DIFF_ANALYZER_SYSTEM_PROMPT,
  source: 'built-in',
  background: false,
  maxRetries: 1,
};

export function createDiffAnalyzerAgent(deps: AgentRunnerDeps): AgentHandler {
  return {
    definition,
    async execute(input: unknown, context?: AgentContext): Promise<AgentResult> {
      const startedAt = Date.now();
      const diff = typeof input === 'string' ? input : JSON.stringify(input);

      let modelConfig;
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

      try {
        const result = await generate(modelConfig, diff, {
          system: definition.systemPrompt,
          signal: context?.signal,
        });

        let output;
        try {
          const match = result.text.match(/```json\s*([\s\S]*?)\s*```/) || [null, result.text];
          output = JSON.parse(match[1]!.trim());
        } catch {
          output = { summary: result.text, changes: [] };
        }

        return {
          status: 'completed',
          output,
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

export const diffAnalyzerAgent: AgentHandler = {
  definition,
  async execute(input: unknown): Promise<AgentResult> {
    const startedAt = Date.now();
    return {
      status: 'completed',
      output: { summary: '스텁 실행 결과', input },
      tokenUsage: ZERO_USAGE,
      durationMs: Date.now() - startedAt,
    };
  },
};
