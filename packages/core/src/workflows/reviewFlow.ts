import { readFileSync } from 'fs';
import { workflowConfigSchema, type WorkflowConfig } from '../swarm/types.js';

// ─── Default Review Workflow ──────────────────────────────────────────────────

/**
 * bluecode push 시 자동 코드 리뷰를 수행하는 기본 워크플로우 반환.
 *
 * DAG 구조:
 *   diff-analyzer ──→ rag-retriever ──→ code-reviewer ──→ pr-writer
 *         │                                   ↑
 *         └───────────────────────────────────┘
 *
 * pr-writer는 code-reviewer 결과가 approved === true일 때만 실행됨.
 */
export function getDefaultReviewFlow(): WorkflowConfig {
  return {
    name: 'review-flow',
    version: '1.0.0',
    description: 'bluecode push 시 스테이징된 변경을 자동 리뷰하는 멀티-에이전트 파이프라인',
    trigger: 'pre-push',
    nodes: [
      {
        id: 'diff-analyzer',
        agent: 'diff-analyzer',
        description: 'git diff --cached 출력을 파일별 변경 의도 요약(DiffSummary)으로 변환',
        input: {
          source: 'git-diff',
        },
        output: 'diff-summary',
        dependsOn: [],
      },
      {
        id: 'rag-retriever',
        agent: 'rag-retriever',
        description: 'diff 요약을 쿼리로 사용해 팀 규칙·컨벤션 컨텍스트를 검색',
        input: {
          source: 'diff-summary',
        },
        output: 'relevant-rules',
        dependsOn: ['diff-analyzer'],
      },
      {
        id: 'code-reviewer',
        agent: 'code-reviewer',
        description: 'diff 요약과 관련 규칙을 종합해 코드 리뷰 결과(ReviewResult)를 생성',
        input: {
          source: ['diff-summary', 'relevant-rules'],
        },
        output: 'review-result',
        dependsOn: ['diff-analyzer', 'rag-retriever'],
      },
      {
        id: 'pr-writer',
        agent: 'pr-writer',
        description: '리뷰 통과 시 Draft PR 제목과 본문을 자동 생성',
        input: {
          source: 'review-result',
        },
        output: 'pr-content',
        dependsOn: ['code-reviewer'],
        condition: {
          field: 'review-result.approved',
          equals: true,
        },
      },
    ],
    edges: [
      {
        source: 'diff-analyzer',
        target: 'code-reviewer',
      },
      {
        source: 'diff-analyzer',
        target: 'rag-retriever',
      },
      {
        source: 'rag-retriever',
        target: 'code-reviewer',
      },
      {
        source: 'code-reviewer',
        target: 'pr-writer',
        condition: {
          field: 'review-result.approved',
          equals: true,
        },
      },
    ],
    onFailure: {
      action: 'block',
      notify: 'terminal',
    },
    timeout: 300,
  };
}

// ─── File-based Workflow Loader ───────────────────────────────────────────────

/**
 * 지정 경로의 JSON 파일을 읽어 WorkflowConfig로 파싱.
 * 파일이 없거나 파싱에 실패하면 getDefaultReviewFlow()를 반환.
 *
 * @param path - 워크플로우 JSON 파일 경로 (예: '.bluecode/workflows/review-flow.json')
 * @returns 파싱된 WorkflowConfig 또는 기본 워크플로우
 */
export function loadWorkflowFromFile(path: string): WorkflowConfig {
  let raw: string;

  try {
    raw = readFileSync(path, 'utf-8');
  } catch {
    return getDefaultReviewFlow();
  }

  const parsed: unknown = JSON.parse(raw);
  const result = workflowConfigSchema.safeParse(parsed);

  if (!result.success) {
    return getDefaultReviewFlow();
  }

  return result.data;
}
