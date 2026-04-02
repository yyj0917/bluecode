export const reviewFlowTemplate = JSON.stringify(
  {
    $schema: 'https://bluecode.dev/schemas/workflow-v1.json',
    name: 'default-review',
    version: '1.0.0',
    description: '기본 코드 리뷰 워크플로우',
    trigger: 'pre-push',
    steps: [
      {
        id: 'diff-analyze',
        agent: 'diff-analyzer',
        description: 'git diff 파싱 및 변경 요약 생성',
        input: {
          source: 'git-diff',
          options: {
            staged: true,
            ignoreWhitespace: true,
          },
        },
        output: 'diff-summary',
      },
      {
        id: 'rag-retrieve',
        agent: 'rag-retriever',
        description: '변경 내용과 관련된 팀 규칙 검색',
        input: {
          source: 'diff-summary',
          options: {
            maxResults: 5,
            searchPaths: ['rules/', 'docs/'],
          },
        },
        output: 'relevant-rules',
        dependsOn: ['diff-analyze'],
      },
      {
        id: 'code-review',
        agent: 'code-reviewer',
        description: 'diff + 규칙 기반 코드 리뷰 수행',
        input: {
          source: ['diff-summary', 'relevant-rules'],
          options: {
            severity: ['error', 'warning'],
            autoFix: false,
          },
        },
        output: 'review-result',
        dependsOn: ['diff-analyze', 'rag-retrieve'],
      },
      {
        id: 'pr-write',
        agent: 'pr-writer',
        description: '리뷰 통과 시 Draft PR 자동 생성',
        input: {
          source: ['diff-summary', 'review-result'],
          options: {
            draft: true,
            template: 'default',
          },
        },
        output: 'pr-url',
        dependsOn: ['code-review'],
        condition: {
          field: 'review-result.passed',
          equals: true,
        },
      },
    ],
    onFailure: {
      action: 'block-push',
      notify: 'terminal',
    },
    timeout: 120,
  },
  null,
  2,
);
