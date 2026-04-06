import { generate } from '../models/adapter.js';
import type { AgentHandler, AgentResult, AgentDefinition, AgentContext } from './types.js';
import { reviewResultSchema, type ReviewResult } from './types.js';
import type { AgentRunnerDeps } from '../swarm/agentRunner.js';
import type { TokenUsage } from '../models/types.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const ZERO_USAGE: TokenUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

const DEFAULT_REJECTED: ReviewResult = {
  approved: false,
  summary: '리뷰 결과를 파싱할 수 없습니다.',
  feedbacks: [],
};

// ─── System Prompt ────────────────────────────────────────────────────────────

const CODE_REVIEWER_SYSTEM_PROMPT = `\
당신은 시니어 코드 리뷰어입니다.

## 역할
팀 컨벤션(규칙)에 따라 코드 변경을 검사합니다. 위반 사항마다 정확한 파일, 줄번호, 이유, 수정 제안을 제공합니다.

## 입력
다음 두 가지 정보가 제공됩니다:

1. **Raw Diff**: git diff 원시 텍스트
2. **Team Convention Context**: [Team Convention Context] ... [End of Convention Context] 블록으로 래핑된 팀 규칙

## 출력 형식
반드시 아래 JSON 스키마를 따르는 유효한 JSON만 출력하세요. 반드시 \`\`\`json 코드 블록으로 감싸서 출력하세요.

\`\`\`json
{
  "approved": true,
  "summary": "리뷰 요약 1-3문장",
  "feedbacks": [
    {
      "file": "src/example.ts",
      "line": 42,
      "severity": "error",
      "message": "무엇이 왜 문제인지 설명",
      "suggestion": "수정 제안 코드 (선택)"
    }
  ]
}
\`\`\`

## 심각도 기준

- **error**: 런타임 에러, 보안 취약점, 심각한 컨벤션 위반. approved를 false로 설정.
- **warning**: 유지보수 문제, 가독성 저하, 경미한 컨벤션 위반. error가 없으면 approved는 true 유지.
- **info**: 스타일 제안, 개선 가능 영역. approved에 영향 없음.

## 규칙
1. 피드백은 반드시 diff에 포함된 변경 줄에 대해서만 작성하세요.
2. 줄번호는 새 파일 기준(@@ 헝크의 + 줄)으로 지정하세요.
3. suggestion이 있으면 복사-붙여넣기 가능한 수정 코드를 제공하세요.
4. 동일한 위반이 여러 곳에 반복되면 대표 1건만 피드백하고 message에 "외 N건" 표시.
5. Team Convention Context가 비어있으면 일반적인 코딩 모범 사례로만 검사하세요.
6. approved 판정: error 심각도 피드백이 1개 이상이면 false, 그 외 true.
`;

// ─── Definition ───────────────────────────────────────────────────────────────

const definition: AgentDefinition = {
  agentId: 'code-reviewer',
  name: 'code-reviewer',
  description: '팀 컨벤션과 diff를 대조하여 코드 위반 사항을 검사하고 수정 제안을 제공',
  whenToUse: '코드 변경이 팀 규칙을 위반하는지 검사하고, 파일/줄 단위 피드백이 필요할 때',
  modelConfigKey: 'code-reviewer',
  systemPrompt: CODE_REVIEWER_SYSTEM_PROMPT,
  source: 'built-in',
  background: false,
  maxRetries: 1,
};

// ─── Parse Helper ─────────────────────────────────────────────────────────────

/**
 * AI 응답 텍스트에서 ReviewResult를 추출하여 Zod로 검증.
 *
 * - ```json ... ``` 블록이 있으면 그 내용만 추출
 * - 없으면 전체 텍스트를 JSON으로 파싱 시도
 * - 파싱·검증 실패 시 기본 rejected 결과 반환
 */
export function parseReviewResult(text: string): ReviewResult {
  const blockMatch = text.match(/```json\s*([\s\S]*?)\s*```/);
  const jsonStr = blockMatch ? blockMatch[1] : text.trim();

  try {
    const parsed = reviewResultSchema.safeParse(JSON.parse(jsonStr ?? ''));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through to default
  }

  return DEFAULT_REJECTED;
}

// ─── Factory ──────────────────────────────────────────────────────────────────

/**
 * Code Reviewer 에이전트 팩토리.
 *
 * @param deps - ModelConfig 조회용 의존성 (AgentRunnerDeps)
 * @returns AgentHandler — diff + RAG 컨텍스트를 받아 ReviewResult를 반환
 *
 * @example
 * const agent = createCodeReviewerAgent({ resolveModelConfig });
 * const result = await agent.execute(`${rawDiff}\n\n${ragContext}`);
 */
export function createCodeReviewerAgent(deps: AgentRunnerDeps): AgentHandler {
  return {
    definition,

    async execute(input: unknown, context?: AgentContext): Promise<AgentResult> {
      const startedAt = Date.now();

      const userMessage = typeof input === 'string' ? input : JSON.stringify(input);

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
        const result = await generate(modelConfig, userMessage, {
          system: definition.systemPrompt,
          signal: context?.signal,
        });

        const reviewResult = parseReviewResult(result.text);

        return {
          status: 'completed',
          output: reviewResult,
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

// ─── Default Export (stub — deps 없이 사용 시) ───────────────────────────────

/** 의존성 없이 임포트할 수 있는 정의 전용 스텁. 실제 AI 호출은 createCodeReviewerAgent 사용. */
export const codeReviewerAgent: AgentHandler = {
  definition,
  async execute(input: unknown): Promise<AgentResult> {
    const startedAt = Date.now();
    return {
      status: 'completed',
      output: { ...DEFAULT_REJECTED, input },
      tokenUsage: ZERO_USAGE,
      durationMs: Date.now() - startedAt,
    };
  },
};
