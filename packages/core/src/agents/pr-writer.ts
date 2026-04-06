import { generate } from '../models/adapter.js';
import type { AgentHandler, AgentResult, AgentDefinition, AgentContext } from './types.js';
import { prContentSchema, reviewResultSchema, type PRContent, type ReviewResult } from './types.js';
import type { AgentRunnerDeps } from '../swarm/agentRunner.js';
import type { TokenUsage } from '../models/types.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const ZERO_USAGE: TokenUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

// ─── System Prompt ────────────────────────────────────────────────────────────

const PR_WRITER_SYSTEM_PROMPT = `\
당신은 GitHub Pull Request 작성 전문가입니다.

## 역할
변경 내용 요약과 코드 리뷰 결과를 바탕으로 팀원이 이해하기 쉬운 PR 제목과 본문을 작성합니다.

## 입력
다음 두 가지 정보가 제공됩니다:

1. **Diff Summary**: 파일별 변경 의도와 카테고리
2. **Review Result**: 리뷰어의 피드백과 승인 상태

## 출력 형식
반드시 아래 JSON 스키마를 따르는 유효한 JSON만 출력하세요. 반드시 \`\`\`json 코드 블록으로 감싸서 출력하세요.

\`\`\`json
{
  "title": "feat: PR 제목 (conventional commit 형식)",
  "body": "## Summary\\n\\n변경 요약...\\n\\n## Changes\\n\\n- 항목 1\\n- 항목 2\\n\\n## Test Plan\\n\\n검증 방법..."
}
\`\`\`

## 규칙
1. title은 conventional commit 형식을 따르세요: type(scope): description
   - type: feat, fix, refactor, test, docs, chore, style, perf, ci
   - scope: 선택적, 주요 변경 영역
   - description: 50자 이내, 소문자 시작, 마침표 없음
2. body 구조:
   - ## Summary: 무엇을 왜 변경했는지 2-3문장
   - ## Changes: 주요 변경사항 bullet list
   - ## Test Plan: 어떻게 검증했는지/해야 하는지
   - ## Notes (선택): 리뷰어를 위한 참고사항
3. 리뷰에서 warning/suggestion이 있었다면 Notes에 "AI 리뷰 참고사항"으로 포함하세요.
4. body에 파일 경로 언급 시 백틱으로 감싸세요.
5. 변경 파일이 5개 이하이면 Changes에 파일 경로를 직접 나열하세요.
`;

// ─── Definition ───────────────────────────────────────────────────────────────

const definition: AgentDefinition = {
  agentId: 'pr-writer',
  name: 'pr-writer',
  description: '변경 내용과 리뷰 결과를 바탕으로 GitHub PR 제목과 본문을 자동 작성',
  whenToUse: '코드 리뷰가 통과된 후 Draft PR의 제목과 본문 마크다운을 생성할 때',
  modelConfigKey: 'pr-writer',
  systemPrompt: PR_WRITER_SYSTEM_PROMPT,
  source: 'built-in',
  background: false,
  maxRetries: 1,
};

// ─── Input Extraction ─────────────────────────────────────────────────────────

interface PrWriterInput {
  diffSummary: unknown;
  reviewResult: ReviewResult | null;
}

function extractPrWriterInput(input: unknown): PrWriterInput {
  if (input === null || typeof input !== 'object') {
    return { diffSummary: input, reviewResult: null };
  }

  const record = input as Record<string, unknown>;

  const diffSummary = record['diff-summary'] ?? record['diffSummary'] ?? null;
  const rawReview = record['review-result'] ?? record['reviewResult'] ?? null;

  const parsed = reviewResultSchema.safeParse(rawReview);
  const reviewResult = parsed.success ? parsed.data : null;

  return { diffSummary, reviewResult };
}

// ─── Parse Helper ─────────────────────────────────────────────────────────────

/**
 * AI 응답 텍스트에서 PRContent를 추출하여 Zod로 검증.
 *
 * - ```json ... ``` 블록이 있으면 그 내용만 추출
 * - 없으면 전체 텍스트를 JSON으로 파싱 시도
 * - 파싱·검증 실패 시 null 반환
 */
export function parsePrContent(text: string): PRContent | null {
  const blockMatch = text.match(/```json\s*([\s\S]*?)\s*```/);
  const jsonStr = blockMatch ? blockMatch[1] : text.trim();

  try {
    const parsed = prContentSchema.safeParse(JSON.parse(jsonStr ?? ''));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }

  return null;
}

// ─── Factory ──────────────────────────────────────────────────────────────────

/**
 * PR Writer 에이전트 팩토리.
 *
 * @param deps - ModelConfig 조회용 의존성 (AgentRunnerDeps)
 * @returns AgentHandler — diff 요약 + 리뷰 결과를 받아 PRContent를 반환
 *
 * @example
 * const agent = createPrWriterAgent({ resolveModelConfig });
 * const result = await agent.execute({
 *   'diff-summary': diffSummary,
 *   'review-result': reviewResult,
 * });
 */
export function createPrWriterAgent(deps: AgentRunnerDeps): AgentHandler {
  return {
    definition,

    async execute(input: unknown, context?: AgentContext): Promise<AgentResult> {
      const startedAt = Date.now();

      const { diffSummary, reviewResult } = extractPrWriterInput(input);

      if (diffSummary === null) {
        return {
          status: 'failed',
          output: null,
          error: 'diff-summary 누락',
          tokenUsage: ZERO_USAGE,
          durationMs: Date.now() - startedAt,
        };
      }

      if (reviewResult === null) {
        return {
          status: 'failed',
          output: null,
          error: 'review-result 누락',
          tokenUsage: ZERO_USAGE,
          durationMs: Date.now() - startedAt,
        };
      }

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

      const prompt = [
        '## Diff Summary',
        JSON.stringify(diffSummary, null, 2),
        '',
        '## Review Result',
        JSON.stringify(reviewResult, null, 2),
      ].join('\n');

      try {
        const result = await generate(modelConfig, prompt, {
          system: definition.systemPrompt,
          signal: context?.signal,
        });

        const prContent = parsePrContent(result.text);
        if (prContent === null) {
          return {
            status: 'failed',
            output: result.text,
            error: `PR 내용 파싱 실패: 유효한 JSON을 찾을 수 없습니다`,
            tokenUsage: result.tokenUsage,
            durationMs: Date.now() - startedAt,
          };
        }

        return {
          status: 'completed',
          output: prContent,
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

/** 의존성 없이 임포트할 수 있는 정의 전용 스텁. 실제 AI 호출은 createPrWriterAgent 사용. */
export const prWriterAgent: AgentHandler = {
  definition,
  async execute(_input: unknown): Promise<AgentResult> {
    const startedAt = Date.now();
    return {
      status: 'failed',
      output: null,
      error: 'prWriterAgent 스텁: createPrWriterAgent(deps)를 사용하세요.',
      tokenUsage: ZERO_USAGE,
      durationMs: Date.now() - startedAt,
    };
  },
};
