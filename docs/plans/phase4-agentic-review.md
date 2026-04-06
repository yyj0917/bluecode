# Phase 4: Agentic Review Pipeline

> `bluecode push` 실행 시 스테이징된 변경을 자동 리뷰하는 멀티-에이전트 파이프라인 설계

---

## 1. 전체 흐름

```
bluecode push
  │
  ├─ 1. git diff --cached ──────────────────────────── getDiff()
  │     └→ raw diff 문자열
  │
  ├─ 2. Diff Analyzer 에이전트 ─────────────────────── diffAnalyzer
  │     └→ 파일별 변경 의도 요약 (DiffSummary)
  │
  ├─ 3. RAG Retriever ──────────────────────────────── ragRetriever
  │     └→ 관련 팀 규칙 컨텍스트 (formatAsContext 결과)
  │
  ├─ 4. Code Reviewer 에이전트 ─────────────────────── codeReviewer
  │     └→ ReviewResult (approved / rejected + 피드백)
  │
  ├─ 5a. 통과 → PR Writer 에이전트 (옵션) ──────────── prWriter
  │       └→ Draft PR 자동 생성
  │
  └─ 5b. 실패 → 터미널 피드백 출력, exit 1
```

### DAG 시각화

```
[diff-analyze] ──→ [rag-retrieve] ──→ [code-review] ──→ [pr-write]
      │                                     ↑               │
      └─────────────────────────────────────┘         (condition:
                                                  review-result.approved
                                                      === true)
```

### 레이어 분리 (topologicalSort 결과)

| 레이어 | 노드             | 병렬 가능 | 설명                          |
|--------|------------------|-----------|-------------------------------|
| 0      | diff-analyze     | -         | 외부 입력 (git-diff) 소비     |
| 1      | rag-retrieve     | -         | diff-summary 의존             |
| 2      | code-review      | -         | diff-summary + relevant-rules |
| 3      | pr-write         | -         | 조건부 (review 통과 시에만)   |

---

## 2. 파일별 설계

### 2.1 `packages/core/src/git/diff.ts`

> 기존 파일 확장 — `parseDiff()` 추가

**현재 구현:**
- `getDiff(repoPath, base?)` — `git diff base HEAD`
- `getStagedDiff(repoPath)` — `git diff --cached`

**추가할 인터페이스:**

```typescript
import type { DiffFile, DiffHunk } from '../agents/types.js';

/**
 * raw unified diff를 파일 단위로 파싱.
 *
 * 패턴: "diff --git a/... b/..." 헤더로 분리 후
 *       각 파일의 @@ 헝크를 추출.
 *
 * @param raw - git diff --cached 또는 git diff의 원시 출력
 * @returns 파일별로 분리된 DiffFile 배열
 *
 * @example
 * const raw = await getStagedDiff('/path/to/repo');
 * const files = parseDiff(raw);
 * // [{ filePath: 'src/index.ts', status: 'modified', hunks: [...], ... }]
 */
export function parseDiff(raw: string): DiffFile[];
```

**핵심 구현 로직:**

```typescript
const DIFF_HEADER_REGEX = /^diff --git a\/(.+?) b\/(.+)$/;
const HUNK_HEADER_REGEX = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const FILE_STATUS_INDICATORS = {
  'new file mode':   'added',
  'deleted file mode': 'deleted',
  'rename from':     'renamed',
  'similarity index': 'renamed',
} as const;

export function parseDiff(raw: string): DiffFile[] {
  if (raw.trim().length === 0) return [];

  const fileSections = splitByDiffHeaders(raw);

  return fileSections.map((section) => {
    const filePath = extractFilePath(section.header);
    const status = detectFileStatus(section.metaLines);
    const hunks = parseHunks(section.body);
    const additions = hunks.reduce((sum, h) => sum + h.additions, 0);
    const deletions = hunks.reduce((sum, h) => sum + h.deletions, 0);

    return { filePath, status, hunks, additions, deletions };
  });
}
```

**에러 케이스:**

| 입력 상태                       | 처리                          |
|---------------------------------|-------------------------------|
| 빈 문자열 / 공백만              | `[]` 반환                     |
| 바이너리 파일 (`Binary files...`) | `hunks: []`, `status: 'binary'` |
| 파싱 불가능한 형식              | 해당 파일 스킵 + `console.warn` |
| `diff --git` 헤더 없는 텍스트   | `[]` 반환                     |

**의존성:** `simple-git` (기존)

---

### 2.2 `packages/core/src/git/pr.ts`

> 기존 파일 확장 — config.json 토큰 읽기 + Draft PR 지원

**현재 구현:**
- `createPullRequest(options: CreatePrOptions)` — Octokit 직접 호출

**추가할 인터페이스:**

```typescript
import type { BlueCodeConfig } from '../../cli/src/templates/config.js';

/** config.json에서 GitHub 설정을 읽어 PR 생성에 필요한 정보 추출 */
export interface PrContext {
  token: string;
  owner: string;
  repo: string;
  baseBranch: string;
  draft: boolean;
  labels: string[];
}

/**
 * .bluecode/config.json + git remote 정보로 PrContext 조립.
 *
 * 토큰 해석 순서:
 * 1. config.json apiKeys.github 값이 "${GITHUB_TOKEN}" 패턴이면 환경변수에서 읽기
 * 2. 환경변수 GITHUB_TOKEN 직접 조회
 * 3. gh CLI auth status에서 토큰 추출 (fallback)
 * 4. 모두 실패 시 PrConfigError throw
 *
 * @throws PrConfigError — 토큰 없음 또는 remote 파싱 실패
 */
export async function resolvePrContext(repoPath: string): Promise<PrContext>;

/**
 * Draft PR 생성 — createPullRequest()를 래핑하여 config 기반 기본값 적용.
 *
 * @returns PR URL (html_url)
 */
export async function createDraftPR(
  context: PrContext,
  title: string,
  body: string,
  headBranch: string,
): Promise<string>;
```

**핵심 구현 로직:**

```typescript
export async function resolvePrContext(repoPath: string): Promise<PrContext> {
  const config = await loadConfig(repoPath);
  const token = resolveToken(config);
  const { owner, repo } = await parseGitRemote(repoPath);
  const baseBranch = await getDefaultBranch(repoPath);

  return {
    token,
    owner,
    repo,
    baseBranch,
    draft: config.pr?.draft ?? true,
    labels: config.pr?.labels ?? [],
  };
}

function resolveToken(config: BlueCodeConfig): string {
  const raw = config.apiKeys?.github;

  // "${ENV_VAR}" 패턴 감지
  const envMatch = raw?.match(/^\$\{(.+)\}$/);
  if (envMatch) {
    const value = process.env[envMatch[1]!];
    if (value) return value;
  }

  // 환경변수 직접 조회
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;

  throw new PrConfigError(
    'GitHub 토큰을 찾을 수 없습니다. ' +
    'config.json의 apiKeys.github을 설정하거나 GITHUB_TOKEN 환경변수를 설정하세요.'
  );
}
```

**에러 케이스:**

| 상황                             | 에러 타입          | 메시지                                   |
|----------------------------------|--------------------|------------------------------------------|
| config.json 없음                 | `PrConfigError`    | `.bluecode/config.json을 찾을 수 없습니다` |
| GitHub 토큰 미설정                | `PrConfigError`    | 토큰 해석 실패 안내 (3가지 방법 제시)     |
| git remote 파싱 실패              | `PrConfigError`    | `git remote origin을 파싱할 수 없습니다`  |
| Octokit API 에러 (401/403/422)   | `PrApiError`       | GitHub API 에러 메시지 전달               |
| 네트워크 에러                     | 재시도 후 throw    | 원본 에러 전파                            |

**의존성:** `@octokit/rest` (기존), `simple-git` (기존)

---

### 2.3 `packages/core/src/agents/types.ts`

> 기존 파일 확장 — Review 파이프라인 전용 타입 추가

**추가할 타입:**

```typescript
// ─── Diff Types ───────────────────────────────────────────────────────────────

/** diff 파일의 변경 상태 */
export const diffFileStatusSchema = z.enum([
  'added',
  'modified',
  'deleted',
  'renamed',
  'binary',
]);
export type DiffFileStatus = z.infer<typeof diffFileStatusSchema>;

/** unified diff의 단일 hunk (@@ ... @@) */
export const diffHunkSchema = z.object({
  /** 원본 파일 시작 줄 */
  oldStart: z.number().int().nonnegative(),
  /** 원본 파일 줄 수 */
  oldLines: z.number().int().nonnegative(),
  /** 새 파일 시작 줄 */
  newStart: z.number().int().nonnegative(),
  /** 새 파일 줄 수 */
  newLines: z.number().int().nonnegative(),
  /** 헝크 헤더 뒤의 컨텍스트 텍스트 (@@ ... @@ <여기>) */
  header: z.string(),
  /** 헝크 전체 텍스트 (+/- 줄 포함) */
  content: z.string(),
  /** 이 헝크의 추가 줄 수 */
  additions: z.number().int().nonnegative(),
  /** 이 헝크의 삭제 줄 수 */
  deletions: z.number().int().nonnegative(),
});
export type DiffHunk = z.infer<typeof diffHunkSchema>;

/** parseDiff()의 반환 단위 — 파일 하나의 diff 정보 */
export const diffFileSchema = z.object({
  /** 파일 경로 (b/ 기준) */
  filePath: z.string(),
  /** 변경 상태 */
  status: diffFileStatusSchema,
  /** 이 파일의 hunk 목록 */
  hunks: z.array(diffHunkSchema),
  /** 총 추가 줄 수 */
  additions: z.number().int().nonnegative(),
  /** 총 삭제 줄 수 */
  deletions: z.number().int().nonnegative(),
});
export type DiffFile = z.infer<typeof diffFileSchema>;

/** Diff Analyzer 에이전트의 출력 — 파일별 변경 의도 요약 */
export const diffSummarySchema = z.object({
  /** 전체 변경에 대한 1-2문장 요약 */
  overallSummary: z.string(),
  /** 파일별 변경 의도 */
  files: z.array(z.object({
    filePath: z.string(),
    status: diffFileStatusSchema,
    /** 이 파일에서 무엇이 왜 변경되었는지 1-2문장 */
    intent: z.string(),
    /** 변경 카테고리 */
    category: z.enum([
      'feature',
      'bugfix',
      'refactor',
      'test',
      'docs',
      'config',
      'style',
      'chore',
    ]),
  })),
  /** 전체 통계 */
  stats: z.object({
    totalFiles: z.number().int().nonnegative(),
    totalAdditions: z.number().int().nonnegative(),
    totalDeletions: z.number().int().nonnegative(),
  }),
});
export type DiffSummary = z.infer<typeof diffSummarySchema>;

// ─── Review Types ─────────────────────────────────────────────────────────────

/** 리뷰 피드백 심각도 */
export const reviewSeveritySchema = z.enum(['error', 'warning', 'info', 'suggestion']);
export type ReviewSeverity = z.infer<typeof reviewSeveritySchema>;

/** 단일 리뷰 피드백 항목 */
export const reviewFeedbackSchema = z.object({
  /** 대상 파일 경로 */
  filePath: z.string(),
  /** 대상 줄 번호 (없으면 파일 전체) */
  line: z.number().int().positive().optional(),
  /** 끝 줄 번호 (범위 지정 시) */
  endLine: z.number().int().positive().optional(),
  /** 심각도 */
  severity: reviewSeveritySchema,
  /** 위반 규칙 이름/ID (RAG 청크의 heading과 매칭) */
  rule: z.string(),
  /** 무엇이 왜 문제인지 설명 */
  message: z.string(),
  /** 수정 제안 (코드 스니펫) */
  suggestion: z.string().optional(),
});
export type ReviewFeedback = z.infer<typeof reviewFeedbackSchema>;

/** Code Reviewer 에이전트의 최종 출력 */
export const reviewResultSchema = z.object({
  /** 통과 여부 — error 심각도 피드백이 0개이면 true */
  approved: z.boolean(),
  /** 피드백 목록 (심각도 순 정렬) */
  feedbacks: z.array(reviewFeedbackSchema),
  /** 리뷰 요약 (1-3문장) */
  summary: z.string(),
  /** 검사한 파일 수 */
  filesReviewed: z.number().int().nonnegative(),
  /** 적용된 규칙 수 */
  rulesApplied: z.number().int().nonnegative(),
});
export type ReviewResult = z.infer<typeof reviewResultSchema>;

// ─── PR Types ─────────────────────────────────────────────────────────────────

/** PR Writer 에이전트의 출력 */
export const prContentSchema = z.object({
  /** PR 제목 (conventional commit 형식 권장) */
  title: z.string(),
  /** PR 본문 마크다운 */
  body: z.string(),
  /** 추천 라벨 */
  suggestedLabels: z.array(z.string()),
});
export type PrContent = z.infer<typeof prContentSchema>;
```

---

### 2.4 `packages/core/src/agents/diffAnalyzer.ts`

> 기존 스텁을 실제 구현으로 교체

**AgentDefinition:**

```typescript
const definition: AgentDefinition = {
  agentId: 'diff-analyzer',
  name: 'Diff Analyzer',
  description: 'git diff를 파싱하여 파일별 변경 의도를 구조화된 JSON으로 요약',
  whenToUse: 'git diff 원시 텍스트를 파싱하여 후속 에이전트가 소비할 수 있는 구조화된 요약이 필요할 때',
  modelConfigKey: 'diff-analyzer',
  source: 'built-in',
  background: false,
  maxRetries: 1,
  systemPrompt: DIFF_ANALYZER_SYSTEM_PROMPT,
};
```

**시스템 프롬프트 전문:**

```typescript
const DIFF_ANALYZER_SYSTEM_PROMPT = `\
당신은 코드 변경 분석 전문가입니다.

## 역할
git diff 원시 텍스트를 받아 각 파일의 변경 의도와 구조를 요약합니다.

## 입력
unified diff 형식의 원시 텍스트가 주어집니다.

## 출력 형식
반드시 아래 JSON 스키마를 따르는 유효한 JSON만 출력하세요. 마크다운 코드 블록이나 설명 텍스트 없이 순수 JSON만 출력합니다.

{
  "overallSummary": "전체 변경에 대한 1-2문장 요약",
  "files": [
    {
      "filePath": "src/example.ts",
      "status": "modified",
      "intent": "이 파일에서 무엇이 왜 변경되었는지 1-2문장",
      "category": "feature | bugfix | refactor | test | docs | config | style | chore"
    }
  ],
  "stats": {
    "totalFiles": 3,
    "totalAdditions": 45,
    "totalDeletions": 12
  }
}

## 규칙
1. 각 파일의 변경 의도를 코드 레벨이 아닌 비즈니스/기능 레벨로 설명하세요.
2. status는 diff 헤더에서 판별하세요: new file → "added", deleted file → "deleted", rename → "renamed", 그 외 → "modified".
3. category는 변경 내용의 주된 목적으로 판별하세요.
4. 바이너리 파일은 intent에 "바이너리 파일 변경"으로 표시하세요.
5. 변경이 없는 파일(빈 diff)은 포함하지 마세요.
6. 파일 수가 20개를 초과하면 상위 20개만 포함하고 overallSummary에 생략된 파일 수를 명시하세요.
`;
```

**입출력 타입:**

| 방향 | 타입               | 설명                                  |
|------|--------------------|---------------------------------------|
| 입력 | `string`           | `getStagedDiff()`의 반환값 (raw diff) |
| 출력 | `DiffSummary`      | JSON 파싱 후 Zod 검증                 |

**execute() 구현 로직:**

```typescript
async execute(input: unknown, context?: AgentContext): Promise<AgentResult> {
  const startedAt = Date.now();
  const rawDiff = typeof input === 'string' ? input : String(input);

  // 빈 diff 처리 — LLM 호출 없이 즉시 반환
  if (rawDiff.trim().length === 0) {
    return {
      status: 'completed',
      output: { overallSummary: '변경 사항 없음', files: [], stats: { totalFiles: 0, totalAdditions: 0, totalDeletions: 0 } },
      tokenUsage: ZERO_USAGE,
      durationMs: Date.now() - startedAt,
    };
  }

  // 토큰 절약: diff가 너무 길면 truncate (maxChars 기준)
  const truncated = truncateDiff(rawDiff, MAX_DIFF_CHARS);

  const modelConfig = deps.resolveModelConfig(definition.modelConfigKey);
  const result = await generate(modelConfig, truncated, {
    system: definition.systemPrompt,
    signal: context?.signal,
  });

  // JSON 파싱 + Zod 검증
  const parsed = diffSummarySchema.safeParse(JSON.parse(extractJson(result.text)));
  if (!parsed.success) {
    return {
      status: 'failed',
      output: result.text,
      error: `출력 파싱 실패: ${parsed.error.message}`,
      tokenUsage: result.tokenUsage,
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    status: 'completed',
    output: parsed.data,
    tokenUsage: result.tokenUsage,
    durationMs: Date.now() - startedAt,
  };
}
```

**에러 케이스:**

| 상황                          | 처리                                                  |
|-------------------------------|-------------------------------------------------------|
| 빈 diff                      | LLM 호출 스킵, 빈 `DiffSummary` 반환 (status: completed) |
| diff > 100,000자             | 끝부분 truncate + overallSummary에 "일부 생략" 명시    |
| LLM 응답이 유효 JSON이 아님  | `status: 'failed'`, 원본 텍스트를 output에 포함        |
| Zod 검증 실패                 | `status: 'failed'`, 에러 메시지 포함                   |
| API 호출 실패 (429/500)      | `agentRunner`의 재시도 로직에 위임                     |

---

### 2.5 `packages/core/src/agents/codeReviewer.ts`

> 기존 스텁을 실제 구현으로 교체

**AgentDefinition:**

```typescript
const definition: AgentDefinition = {
  agentId: 'code-reviewer',
  name: 'Code Reviewer',
  description: '팀 컨벤션과 diff를 대조하여 코드 위반 사항을 검사하고 수정 제안을 제공',
  whenToUse: '코드 변경이 팀 규칙을 위반하는지 검사하고, 파일/줄 단위 피드백이 필요할 때',
  modelConfigKey: 'code-reviewer',
  source: 'built-in',
  background: false,
  maxRetries: 1,
  systemPrompt: CODE_REVIEWER_SYSTEM_PROMPT,
};
```

**시스템 프롬프트 전문:**

```typescript
const CODE_REVIEWER_SYSTEM_PROMPT = `\
당신은 시니어 코드 리뷰어입니다.

## 역할
팀 컨벤션(규칙)에 따라 코드 변경을 검사합니다. 위반 사항마다 정확한 파일, 줄번호, 이유, 수정 제안을 제공합니다.

## 입력
다음 두 가지 정보가 제공됩니다:

1. **Diff Summary**: 변경된 파일 목록과 각 파일의 변경 의도
2. **Team Convention Context**: [Team Convention Context] ... [End of Convention Context] 블록으로 래핑된 팀 규칙

## 출력 형식
반드시 아래 JSON 스키마를 따르는 유효한 JSON만 출력하세요. 마크다운 코드 블록이나 설명 텍스트 없이 순수 JSON만 출력합니다.

{
  "approved": true | false,
  "feedbacks": [
    {
      "filePath": "src/example.ts",
      "line": 42,
      "endLine": 45,
      "severity": "error | warning | info | suggestion",
      "rule": "위반한 규칙 이름",
      "message": "무엇이 왜 문제인지 설명",
      "suggestion": "수정 제안 코드 (선택)"
    }
  ],
  "summary": "리뷰 요약 1-3문장",
  "filesReviewed": 5,
  "rulesApplied": 3
}

## 심각도 기준

- **error**: 런타임 에러, 보안 취약점, 심각한 컨벤션 위반 (빌드/테스트 실패 원인). approved를 false로 설정.
- **warning**: 유지보수 문제, 가독성 저하, 경미한 컨벤션 위반. error가 없으면 approved는 true 유지.
- **info**: 스타일 제안, 개선 가능 영역. approved에 영향 없음.
- **suggestion**: 선택적 개선 사항, 대안 제시. approved에 영향 없음.

## 규칙
1. 피드백은 반드시 diff에 포함된 변경 줄에 대해서만 작성하세요. 변경되지 않은 코드는 검사하지 마세요.
2. 줄번호는 새 파일 기준(@@ 헝크의 + 줄)으로 지정하세요.
3. rule 필드는 Team Convention Context에서 참조한 heading과 일치시키세요.
4. suggestion이 있으면 복사-붙여넣기 가능한 수정 코드를 제공하세요.
5. 동일한 위반이 여러 곳에 반복되면 대표 1건만 피드백하고 message에 "외 N건" 표시.
6. Team Convention Context가 비어있으면 일반적인 코딩 모범 사례로만 검사하세요.
7. approved 판정: error 심각도 피드백이 1개 이상이면 false, 그 외 true.
`;
```

**입출력 타입:**

| 방향 | 타입                          | 설명                                                     |
|------|-------------------------------|----------------------------------------------------------|
| 입력 | `{ 'diff-summary': DiffSummary, 'relevant-rules': string }` | Coordinator의 `resolveInput` (array source)이 병합한 객체 |
| 출력 | `ReviewResult`                | JSON 파싱 후 Zod 검증                                    |

**execute() 구현 로직:**

```typescript
async execute(input: unknown, context?: AgentContext): Promise<AgentResult> {
  const startedAt = Date.now();

  // input은 { 'diff-summary': DiffSummary, 'relevant-rules': string } 형태
  const { diffSummary, rawDiff, ragContext } = extractReviewInput(input);

  const prompt = buildReviewPrompt(diffSummary, rawDiff, ragContext);
  const modelConfig = deps.resolveModelConfig(definition.modelConfigKey);

  const result = await generate(modelConfig, prompt, {
    system: definition.systemPrompt,
    signal: context?.signal,
  });

  const parsed = reviewResultSchema.safeParse(JSON.parse(extractJson(result.text)));
  if (!parsed.success) {
    return {
      status: 'failed',
      output: result.text,
      error: `리뷰 결과 파싱 실패: ${parsed.error.message}`,
      tokenUsage: result.tokenUsage,
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    status: 'completed',
    output: parsed.data,
    tokenUsage: result.tokenUsage,
    durationMs: Date.now() - startedAt,
  };
}

function buildReviewPrompt(
  diffSummary: DiffSummary,
  rawDiff: string,
  ragContext: string,
): string {
  return [
    '## Diff Summary',
    JSON.stringify(diffSummary, null, 2),
    '',
    '## Raw Diff',
    rawDiff,
    '',
    ragContext,  // [Team Convention Context] ... [End of Convention Context]
  ].join('\n');
}
```

**에러 케이스:**

| 상황                             | 처리                                        |
|----------------------------------|---------------------------------------------|
| input에 diff-summary 없음       | `status: 'failed'`, `error: 'diff-summary 누락'` |
| RAG 컨텍스트 비어있음            | 정상 진행 (일반 모범 사례로 리뷰)           |
| LLM 응답 JSON 파싱 실패         | `status: 'failed'`, 원본 텍스트 output      |
| Zod 검증 실패                    | `status: 'failed'`, 검증 에러 포함          |
| 토큰 한도 초과 (diff 너무 큼)    | prompt 빌드 시 diff 요약만 사용, 원시 diff 생략 |

---

### 2.6 `packages/core/src/agents/prWriter.ts`

> 기존 스텁을 실제 구현으로 교체

**AgentDefinition:**

```typescript
const definition: AgentDefinition = {
  agentId: 'pr-writer',
  name: 'PR Writer',
  description: '변경 내용과 리뷰 결과를 바탕으로 GitHub PR 제목과 본문을 자동 작성',
  whenToUse: '코드 리뷰가 통과된 후 Draft PR의 제목과 본문 마크다운을 생성할 때',
  modelConfigKey: 'pr-writer',
  source: 'built-in',
  background: false,
  maxRetries: 1,
  systemPrompt: PR_WRITER_SYSTEM_PROMPT,
};
```

**시스템 프롬프트 전문:**

```typescript
const PR_WRITER_SYSTEM_PROMPT = `\
당신은 GitHub Pull Request 작성 전문가입니다.

## 역할
변경 내용 요약과 코드 리뷰 결과를 바탕으로 팀원이 이해하기 쉬운 PR 제목과 본문을 작성합니다.

## 입력
다음 두 가지 정보가 제공됩니다:

1. **Diff Summary**: 파일별 변경 의도와 카테고리
2. **Review Result**: 리뷰어의 피드백과 승인 상태

## 출력 형식
반드시 아래 JSON 스키마를 따르는 유효한 JSON만 출력하세요.

{
  "title": "feat: PR 제목 (conventional commit 형식)",
  "body": "## Summary\\n\\n변경 요약...\\n\\n## Changes\\n\\n- 항목 1\\n- 항목 2\\n\\n## Test Plan\\n\\n검증 방법...",
  "suggestedLabels": ["feature", "ai-reviewed"]
}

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
6. suggestedLabels에는 변경 카테고리를 반영하세요.
`;
```

**입출력 타입:**

| 방향 | 타입                          | 설명                                                     |
|------|-------------------------------|----------------------------------------------------------|
| 입력 | `{ 'diff-summary': DiffSummary, 'review-result': ReviewResult }` | Coordinator의 `resolveInput` (array source)이 병합한 객체 |
| 출력 | `PrContent`                   | JSON 파싱 후 Zod 검증                                    |

**execute() 구현 로직:**

```typescript
async execute(input: unknown, context?: AgentContext): Promise<AgentResult> {
  const startedAt = Date.now();

  const { diffSummary, reviewResult } = extractPrWriterInput(input);

  const prompt = [
    '## Diff Summary',
    JSON.stringify(diffSummary, null, 2),
    '',
    '## Review Result',
    JSON.stringify(reviewResult, null, 2),
  ].join('\n');

  const modelConfig = deps.resolveModelConfig(definition.modelConfigKey);
  const result = await generate(modelConfig, prompt, {
    system: definition.systemPrompt,
    signal: context?.signal,
  });

  const parsed = prContentSchema.safeParse(JSON.parse(extractJson(result.text)));
  if (!parsed.success) {
    return {
      status: 'failed',
      output: result.text,
      error: `PR 내용 파싱 실패: ${parsed.error.message}`,
      tokenUsage: result.tokenUsage,
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    status: 'completed',
    output: parsed.data,
    tokenUsage: result.tokenUsage,
    durationMs: Date.now() - startedAt,
  };
}
```

**에러 케이스:**

| 상황                          | 처리                                           |
|-------------------------------|------------------------------------------------|
| diff-summary 누락             | `status: 'failed'`, `error: 'diff-summary 누락'` |
| review-result 누락            | `status: 'failed'`, `error: 'review-result 누락'` |
| LLM 응답 파싱 실패            | `status: 'failed'`, 원본 텍스트 포함           |
| title이 너무 긴 경우 (>72자)  | 정상 반환 (워크플로우 후처리에서 truncate)     |

---

### 2.7 `packages/core/src/agents/ragRetriever.ts`

> 기존 스텁을 실제 구현으로 교체 — LLM 호출 없음 (fuse.js 기반)

**현재:** stub handler가 `{ rules: [], input }`을 반환.

**실제 구현:**

```typescript
import { buildIndex, createRetriever } from '../rag/index.js';
import type { AgentHandler, AgentResult, AgentDefinition, AgentContext } from './types.js';
import type { DiffSummary } from './types.js';

const ZERO_USAGE: TokenUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

const definition: AgentDefinition = {
  agentId: 'rag-retriever',
  name: 'RAG Retriever',
  description: 'diff 요약을 기반으로 관련 팀 규칙을 fuse.js 텍스트 검색으로 조회',
  whenToUse: 'diff 요약이 완료된 후, 관련 팀 컨벤션 문서를 검색하여 코드 리뷰 컨텍스트를 준비할 때',
  modelConfigKey: 'rag-retriever',
  systemPrompt: '',
  source: 'built-in',
  background: false,
  maxRetries: 0,
};
```

**execute() 구현 로직:**

```typescript
export function createRagRetrieverHandler(projectRoot: string): AgentHandler {
  return {
    definition,

    async execute(input: unknown, context?: AgentContext): Promise<AgentResult> {
      const startedAt = Date.now();

      // 1. input에서 검색 쿼리 추출
      const query = buildSearchQuery(input);
      if (query.length === 0) {
        return {
          status: 'completed',
          output: '',  // 빈 컨텍스트
          tokenUsage: ZERO_USAGE,
          durationMs: Date.now() - startedAt,
        };
      }

      // 2. 인덱스 빌드 (파일 시스템에서 .bluecode/rules/, .bluecode/docs/ 읽기)
      const index = await buildIndex(projectRoot);

      // 3. 검색 + 포맷팅
      const retriever = createRetriever(index);
      const formatted = retriever.retrieve(query);

      return {
        status: 'completed',
        output: formatted,  // "[Team Convention Context]\n...\n[End of Convention Context]"
        tokenUsage: ZERO_USAGE,  // LLM 호출 없음
        durationMs: Date.now() - startedAt,
      };
    },
  };
}

/**
 * DiffSummary에서 검색 쿼리를 구성.
 * 전략: overallSummary + 각 파일의 intent를 결합하여 검색.
 */
function buildSearchQuery(input: unknown): string {
  // input이 DiffSummary 객체인 경우
  if (input !== null && typeof input === 'object' && 'overallSummary' in input) {
    const summary = input as DiffSummary;
    const parts = [summary.overallSummary];
    for (const file of summary.files.slice(0, 5)) {
      parts.push(file.intent);
    }
    return parts.join(' ');
  }

  // input이 문자열인 경우 (직접 쿼리)
  if (typeof input === 'string') return input;

  // 그 외: JSON.stringify
  return typeof input === 'string' ? input : JSON.stringify(input);
}
```

**핵심 설계 결정:**
- LLM 호출 없음 → `tokenUsage`는 항상 0
- `modelConfigKey: 'rag-retriever'`의 provider는 `'none'` → ModelConfig 조회 시 `generate()` 호출 불가 가드
- 프로젝트 루트를 생성자 주입 → 테스트 시 임시 디렉토리 사용 가능

---

### 2.8 `packages/core/src/workflows/reviewFlow.ts`

> 리뷰 워크플로우를 코드로 정의 + `.bluecode/workflows/review-flow.json` 로드 지원

**인터페이스:**

```typescript
import type { WorkflowConfig } from '../swarm/types.js';

/**
 * 코드 기반 기본 리뷰 워크플로우 생성.
 *
 * 이 함수는 .bluecode/workflows/review-flow.json이 없을 때
 * 폴백으로 사용되는 하드코딩된 워크플로우를 반환합니다.
 */
export function createDefaultReviewWorkflow(): WorkflowConfig;

/**
 * .bluecode/workflows/review-flow.json을 읽어 WorkflowConfig로 파싱.
 *
 * @param projectRoot - 프로젝트 루트 경로
 * @returns 파싱된 WorkflowConfig 또는 파일이 없으면 null
 * @throws WorkflowConfigError — 파일은 있지만 파싱/검증 실패 시
 */
export async function loadReviewWorkflow(
  projectRoot: string,
): Promise<WorkflowConfig | null>;

/**
 * 워크플로우 로드 통합 진입점.
 *
 * 1. .bluecode/workflows/review-flow.json 시도
 * 2. 없으면 createDefaultReviewWorkflow() 폴백
 *
 * @returns 항상 유효한 WorkflowConfig
 */
export async function resolveReviewWorkflow(
  projectRoot: string,
): Promise<WorkflowConfig>;
```

**기본 워크플로우 정의:**

```typescript
export function createDefaultReviewWorkflow(): WorkflowConfig {
  return {
    name: 'default-review',
    version: '1.0.0',
    description: '기본 코드 리뷰 워크플로우',
    trigger: 'pre-push',
    nodes: [
      {
        id: 'diff-analyze',
        agent: 'diff-analyzer',
        description: 'git diff 파싱 및 변경 요약 생성',
        input: { source: 'git-diff' },
        output: 'diff-summary',
        dependsOn: [],
      },
      {
        id: 'rag-retrieve',
        agent: 'rag-retriever',
        description: '변경 내용과 관련된 팀 규칙 검색',
        input: { source: 'diff-summary' },
        output: 'relevant-rules',
        dependsOn: ['diff-analyze'],
      },
      {
        id: 'code-review',
        agent: 'code-reviewer',
        description: 'diff + 규칙 기반 코드 리뷰 수행',
        input: { source: ['diff-summary', 'relevant-rules'] },
        output: 'review-result',
        dependsOn: ['diff-analyze', 'rag-retrieve'],
      },
      {
        id: 'pr-write',
        agent: 'pr-writer',
        description: '리뷰 통과 시 Draft PR 자동 생성',
        input: { source: ['diff-summary', 'review-result'] },
        output: 'pr-content',
        dependsOn: ['code-review'],
        condition: {
          field: 'review-result.approved',
          equals: true,
        },
      },
    ],
    edges: [],
    onFailure: { action: 'block', notify: 'terminal' },
    timeout: 120,
  };
}
```

**JSON 로더 구현:**

```typescript
export async function loadReviewWorkflow(projectRoot: string): Promise<WorkflowConfig | null> {
  const filePath = path.join(projectRoot, '.bluecode', 'workflows', 'review-flow.json');

  if (!existsSync(filePath)) return null;

  const raw = await readFile(filePath, 'utf-8');
  const json = JSON.parse(raw);

  // review-flow.json의 steps[] → WorkflowConfig의 nodes[] 변환
  const config = normalizeWorkflowJson(json);

  // Zod 검증
  const parsed = workflowConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new WorkflowConfigError(
      `review-flow.json 검증 실패: ${parsed.error.message}`,
    );
  }

  return parsed.data;
}

/**
 * review-flow.json의 legacy steps[] 형식을 nodes[] 형식으로 정규화.
 *
 * steps[].id → nodes[].id
 * steps[].dependsOn (없으면 빈 배열) → nodes[].dependsOn
 * onFailure.action: 'block-push' → 'block' 변환
 */
function normalizeWorkflowJson(json: Record<string, unknown>): Record<string, unknown>;
```

**에러 케이스:**

| 상황                              | 처리                                                  |
|-----------------------------------|-------------------------------------------------------|
| review-flow.json 없음             | `null` 반환 → `resolveReviewWorkflow`에서 폴백 사용   |
| JSON 파싱 에러                    | `WorkflowConfigError` throw                           |
| Zod 검증 실패                     | `WorkflowConfigError` throw (상세 에러 포함)          |
| steps[]에 순환 의존성             | `Coordinator.run()`에서 `topologicalSort`가 catch     |
| 알 수 없는 agent ID              | `Coordinator.run()`에서 `resolveHandler` 실패 시 catch |

---

## 3. `bluecode push` CLI 명령 통합

> `packages/cli/src/commands/push.ts` (신규)

```typescript
import { getStagedDiff } from '@bluecode/core/git/diff';
import { resolveReviewWorkflow } from '@bluecode/core/workflows/reviewFlow';
import { Coordinator } from '@bluecode/core/swarm/coordinator';
import { createAgentHandler } from '@bluecode/core/swarm/agentRunner';
import { createRagRetrieverHandler } from '@bluecode/core/agents/ragRetriever';
import type { ReviewResult } from '@bluecode/core/agents/types';

export async function runPush(options: PushOptions): Promise<void> {
  const cwd = process.cwd();

  // 1. 스테이징 확인
  const rawDiff = await getStagedDiff(cwd);
  if (rawDiff.trim().length === 0) {
    warn('스테이징된 변경이 없습니다. git add 후 다시 시도하세요.');
    process.exit(1);
  }

  // 2. 워크플로우 로드
  const workflow = await resolveReviewWorkflow(cwd);

  // 3. 에이전트 핸들러 레지스트리 구성
  const handlers = buildAgentRegistry(cwd);

  // 4. Coordinator로 워크플로우 실행
  const coordinator = new Coordinator({
    resolveHandler: (agentId) => {
      const handler = handlers.get(agentId);
      if (!handler) throw new Error(`Unknown agent: ${agentId}`);
      return handler;
    },
    saveSnapshot: async (snapshot) => {
      await writeSnapshot(cwd, snapshot);
    },
  });

  // git-diff를 외부 입력으로 결과에 미리 주입
  const workflowWithInput = injectExternalInput(workflow, 'git-diff', rawDiff);

  const run = await coordinator.run(workflowWithInput);

  // 5. 결과 처리
  if (run.status === 'failed') {
    renderFailure(run);
    process.exit(1);
  }

  const reviewResult = run.results['review-result'] as ReviewResult | null;
  if (reviewResult && !reviewResult.approved) {
    renderReviewFeedback(reviewResult);
    process.exit(1);
  }

  // 6. PR 생성 (옵션)
  const prContent = run.results['pr-content'];
  if (prContent && options.createPr) {
    const prUrl = await createDraftPR(/* ... */);
    success(`Draft PR 생성 완료: ${prUrl}`);
  }

  success('리뷰 통과! Push를 진행합니다.');
}
```

**터미널 출력 (실패 시):**

```
✖ Code Review Failed

  src/utils/auth.ts:42
    error  [No Default Exports] default export 사용 금지 — named export로 변경하세요
    ┊ suggestion: export function authenticate() { ... }

  src/api/handler.ts:15-18
    warning  [Error Handling] catch 블록에서 에러를 무시하고 있습니다
    ┊ suggestion: logger.error('handler failed', { error }); throw error;

  ──────────────────────────────
  2 errors, 1 warning | 5 files reviewed | 3 rules applied

  리뷰를 통과하려면 error 수준 위반을 수정하세요.
```

---

## 4. 외부 입력 주입 패턴

현재 `Coordinator.run()`은 `resolveInput()`에서 `source: 'git-diff'`를 외부 소스로 처리하여 `"git-diff"` 문자열을 반환한다. 실제 raw diff를 전달하려면 **워크플로우 실행 전에 결과에 미리 주입**하는 패턴이 필요하다.

```typescript
/**
 * 외부 데이터를 WorkflowRun.results에 미리 주입.
 *
 * Coordinator.run() 내부에서 workflowRun.results를 초기 빈 객체로 생성하므로,
 * 이 함수는 config를 받아 initialResults 필드를 추가한 확장 config를 반환한다.
 *
 * 대안: Coordinator.run()에 initialResults 파라미터를 추가.
 */

// Coordinator 확장 (권장)
interface CoordinatorRunOptions {
  /** 외부 입력 — 워크플로우 시작 전 results에 미리 주입 */
  initialResults?: Record<string, unknown>;
}

// Coordinator.run() 수정
async run(config: WorkflowConfig, options?: CoordinatorRunOptions): Promise<WorkflowRun> {
  const workflowRun: WorkflowRun = {
    // ...
    results: { ...options?.initialResults },  // 외부 입력 주입
    // ...
  };
  // ...
}

// CLI에서 호출
const run = await coordinator.run(workflow, {
  initialResults: { 'git-diff': rawDiff },
});
```

---

## 5. 토큰 비용 관리

> `docs/analysis/04-token-management.md` §6 적용

### 에이전트별 모델 배정

| 에이전트       | config.json 키    | 기본 모델                     | 근거                     |
|----------------|-------------------|-------------------------------|--------------------------|
| diff-analyzer  | `diff-analyzer`   | claude-haiku-4-5-20251001     | 빠르고 저렴한 요약       |
| rag-retriever  | `rag-retriever`   | none (fuse.js)                | LLM 호출 불필요          |
| code-reviewer  | `code-reviewer`   | claude-sonnet-4-6             | 정확한 분석 필요         |
| pr-writer      | `pr-writer`       | claude-sonnet-4-6             | 자연스러운 문장력        |

### 비용 추정 (일반적인 PR 기준)

| 에이전트       | 예상 입력 토큰 | 예상 출력 토큰 | 예상 비용     |
|----------------|---------------|---------------|---------------|
| diff-analyzer  | ~4,000        | ~500          | ~$0.005       |
| rag-retriever  | 0             | 0             | $0            |
| code-reviewer  | ~8,000        | ~1,000        | ~$0.039       |
| pr-writer      | ~3,000        | ~500          | ~$0.016       |
| **합계**       | **~15,000**   | **~2,000**    | **~$0.06**    |

### 예산 정책 통합

```typescript
// config.json의 review 섹션에 예산 설정 추가
{
  "review": {
    "blockOnFailure": true,
    "severityThreshold": "warning",
    "maxTokensPerReview": 8000,
    "budgetPerRun": {
      "softLimitUSD": 0.10,
      "hardLimitUSD": 0.50,
      "modelFallbackChain": ["claude-sonnet-4-6", "claude-haiku-4-5"]
    }
  }
}
```

예산 초과 시:
1. `softLimit` 초과 → code-reviewer를 haiku로 다운그레이드
2. `hardLimit` 초과 → 워크플로우 중단, "비용 한도 초과" 에러 출력

---

## 6. 스냅샷 저장

각 워크플로우 실행의 상태가 `.bluecode/state.json`에 저장된다.

```typescript
// saveSnapshot 구현
async function writeSnapshot(projectRoot: string, snapshot: WorkflowSnapshot): Promise<void> {
  const statePath = path.join(projectRoot, '.bluecode', 'state.json');
  await writeFile(statePath, JSON.stringify(snapshot, null, 2), 'utf-8');
}
```

**state.json 예시:**

```json
{
  "run": {
    "id": "abc123",
    "config": { "name": "default-review", "..." : "..." },
    "status": "completed",
    "results": {
      "git-diff": "(raw diff...)",
      "diff-summary": { "overallSummary": "인증 로직 리팩토링", "files": ["..."] },
      "relevant-rules": "[Team Convention Context]...",
      "review-result": { "approved": true, "feedbacks": [], "..." : "..." },
      "pr-content": { "title": "refactor(auth): ...", "body": "..." }
    },
    "taskIds": { "diff-analyze": "t1", "rag-retrieve": "t2", "code-review": "t3", "pr-write": "t4" },
    "skippedNodes": [],
    "startedAt": 1712000000000,
    "completedAt": 1712000015000
  },
  "tasks": {
    "t1": { "id": "t1", "agentId": "diff-analyzer", "status": "completed", "tokenUsage": { "input_tokens": 4200, "output_tokens": 480 }, "..." : "..." },
    "t2": { "id": "t2", "agentId": "rag-retriever", "status": "completed", "tokenUsage": { "input_tokens": 0, "output_tokens": 0 }, "..." : "..." },
    "t3": { "id": "t3", "agentId": "code-reviewer", "status": "completed", "tokenUsage": { "input_tokens": 8100, "output_tokens": 950 }, "..." : "..." },
    "t4": { "id": "t4", "agentId": "pr-writer", "status": "completed", "tokenUsage": { "input_tokens": 2800, "output_tokens": 520 }, "..." : "..." }
  },
  "timestamp": 1712000015500
}
```

---

## 7. JSON 추출 유틸리티

모든 에이전트가 LLM 출력에서 JSON을 추출하는 공통 패턴이 필요하다.

```typescript
// packages/core/src/utils/json-extract.ts

/**
 * LLM 응답 텍스트에서 JSON 블록을 추출.
 *
 * 처리 순서:
 * 1. 전체 텍스트가 유효 JSON이면 그대로 반환
 * 2. ```json ... ``` 코드 블록이 있으면 내부 텍스트 반환
 * 3. 첫 { ~ 마지막 } 범위 추출 시도
 * 4. 모두 실패 시 원본 텍스트 그대로 반환 (호출자가 JSON.parse 시 에러)
 */
export function extractJson(text: string): string;
```

---

## 8. 구현 순서 (의존 관계 기준)

```
1. agents/types.ts (DiffFile, ReviewResult 등 타입 추가)
   ↓
2. git/diff.ts (parseDiff 추가)
   ↓
3. utils/json-extract.ts (공통 유틸리티)
   ↓
4. agents/ragRetriever.ts (fuse.js 기반, LLM 불필요)
   ↓
5. agents/diffAnalyzer.ts (LLM 호출 + JSON 파싱)
   ↓
6. agents/codeReviewer.ts (LLM 호출 + JSON 파싱)
   ↓
7. agents/prWriter.ts (LLM 호출 + JSON 파싱)
   ↓
8. workflows/reviewFlow.ts (워크플로우 정의 + JSON 로더)
   ↓
9. Coordinator 확장 (initialResults 파라미터)
   ↓
10. git/pr.ts 확장 (resolvePrContext + createDraftPR)
   ↓
11. cli/commands/push.ts (전체 통합)
```

---

## 9. 테스트 계획

### 단위 테스트

| 파일                    | 테스트 항목                                                           |
|-------------------------|-----------------------------------------------------------------------|
| `git/diff.ts`           | parseDiff: 빈 입력, 단일 파일, 다중 파일, 바이너리, rename            |
| `agents/types.ts`       | Zod 스키마 검증: DiffSummary, ReviewResult, PrContent 유효/무효 케이스 |
| `utils/json-extract.ts` | 순수 JSON, 코드블록 래핑, 텍스트 혼합, 중첩 {} 케이스                 |
| `agents/ragRetriever.ts`| buildSearchQuery: DiffSummary 입력, 문자열 입력, 빈 입력              |
| `agents/diffAnalyzer.ts`| 빈 diff 조기 반환, 정상 LLM 응답 파싱, 파싱 실패 처리                |
| `agents/codeReviewer.ts`| 정상 응답, 파싱 실패, RAG 컨텍스트 비어있을 때                        |
| `agents/prWriter.ts`    | 정상 응답, 파싱 실패, 입력 누락 시 에러                               |
| `workflows/reviewFlow.ts`| 기본 워크플로우 구조 검증, JSON 로드, 정규화, 검증 실패               |
| `git/pr.ts`             | resolveToken: 환경변수 패턴, 직접 환경변수, 미설정                    |

### 통합 테스트

| 시나리오                          | 검증 사항                                                |
|-----------------------------------|----------------------------------------------------------|
| 전체 워크플로우 — 리뷰 통과       | 4개 노드 모두 completed, pr-content 생성됨               |
| 전체 워크플로우 — 리뷰 거부       | code-review rejected, pr-write 스킵됨, exit 1            |
| 빈 diff                          | diff-analyze가 빈 결과 반환, 나머지 노드 실행되지 않음   |
| 워크플로우 타임아웃                | coordinator가 cancel() 호출, status: failed              |
| config.json에서 모델 오버라이드    | 커스텀 모델이 해당 에이전트에 적용됨                     |

---

## 10. 기존 코드와의 호환성

### 변경이 필요한 기존 파일

| 파일                              | 변경 내용                                    |
|-----------------------------------|----------------------------------------------|
| `packages/core/src/git/diff.ts`   | `parseDiff()` 함수 추가                      |
| `packages/core/src/git/pr.ts`     | `resolvePrContext()`, `createDraftPR()` 추가  |
| `packages/core/src/agents/types.ts`| Diff/Review/PR 타입 추가                    |
| `packages/core/src/agents/diff-analyzer.ts` | 스텁 → 실제 구현                  |
| `packages/core/src/agents/code-reviewer.ts` | 스텁 → 실제 구현                  |
| `packages/core/src/agents/pr-writer.ts`     | 스텁 → 실제 구현                  |
| `packages/core/src/agents/rag-retriever.ts` | 스텁 → 실제 구현                  |
| `packages/core/src/swarm/coordinator.ts`    | `run()`에 `initialResults` 옵션 추가 |

### 신규 파일

| 파일                                           | 역할                          |
|------------------------------------------------|-------------------------------|
| `packages/core/src/workflows/reviewFlow.ts`    | 워크플로우 정의 + JSON 로더   |
| `packages/core/src/utils/json-extract.ts`      | LLM 출력 JSON 추출           |
| `packages/cli/src/commands/push.ts`            | `bluecode push` CLI 진입점   |

### 변경하지 않는 파일

| 파일                                    | 이유                                        |
|-----------------------------------------|---------------------------------------------|
| `packages/core/src/swarm/types.ts`      | WorkflowConfig 스키마 변경 불필요           |
| `packages/core/src/swarm/mailbox.ts`    | 현재 구현으로 충분                          |
| `packages/core/src/swarm/task-runner.ts`| 현재 구현으로 충분                          |
| `packages/core/src/rag/`               | 현재 chunker/indexer/retriever 그대로 사용  |
| `packages/core/src/models/adapter.ts`  | 현재 generate() 그대로 사용                 |
