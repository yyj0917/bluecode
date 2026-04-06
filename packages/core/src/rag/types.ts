import { z } from 'zod';

// ─── Chunk ──────────────────────────────────────────────────────────────────

/** 마크다운 파일에서 heading 기준으로 분할된 의미 단위 */
export const chunkSchema = z.object({
  /** 원본 마크다운 파일의 절대 경로 */
  filePath: z.string(),
  /** heading 텍스트 (예: "## TypeScript Rules"). 최상위 청크는 파일명 */
  heading: z.string(),
  /** heading depth (1=h1, 2=h2, ...). 0=파일 전체 또는 heading 없는 영역 */
  headingDepth: z.number().int().min(0).max(6),
  /** 청크 텍스트 본문 */
  content: z.string(),
  /** 원본 파일 내 시작 줄 번호 (1-based) */
  startLine: z.number().int().positive(),
  /** 원본 파일 내 끝 줄 번호 (inclusive) */
  endLine: z.number().int().positive(),
  /** 대략적 토큰 수 (chars / 4 근사) */
  estimatedTokens: z.number().int().nonnegative(),
});
export type Chunk = z.infer<typeof chunkSchema>;

// ─── IndexedDocument ────────────────────────────────────────────────────────

/** 인덱싱된 마크다운 문서 — 파일 단위 메타데이터 + 청크 목록 */
export const indexedDocumentSchema = z.object({
  /** 원본 파일 절대 경로 */
  filePath: z.string(),
  /** 파일명 (확장자 포함) */
  fileName: z.string(),
  /** 파일에서 추출된 청크 목록 */
  chunks: z.array(chunkSchema),
  /** 마지막 인덱싱 시각 (ISO 8601) */
  indexedAt: z.string().datetime(),
});
export type IndexedDocument = z.infer<typeof indexedDocumentSchema>;

// ─── RetrievalResult ────────────────────────────────────────────────────────

/** 검색 결과 — 매칭된 청크 + 점수 */
export const retrievalResultSchema = z.object({
  chunk: chunkSchema,
  /** fuse.js 매칭 점수 (0 = 완전 일치, 1 = 불일치) */
  score: z.number().min(0).max(1),
});
export type RetrievalResult = z.infer<typeof retrievalResultSchema>;

// ─── Retriever Config ───────────────────────────────────────────────────────

export const retrieverConfigSchema = z.object({
  /** 반환할 최대 청크 수 */
  topK: z.number().int().positive().default(5),
  /** fuse.js threshold (0=exact, 1=match all). 낮을수록 엄격 */
  scoreThreshold: z.number().min(0).max(1).default(0.4),
  /** 인덱싱할 디렉토리 목록 (프로젝트 루트 기준 상대 경로) */
  directories: z.array(z.string()).default(['.bluecode/rules', '.bluecode/docs']),
});
export type RetrieverConfig = z.infer<typeof retrieverConfigSchema>;
