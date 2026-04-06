# Plan: Phase 3 — Lightweight RAG Pipeline

**Status**: 📋 Planned
**Created**: 2026-04-06
**Phase**: 3 — Convention-Aware Code Review
**Dependencies**: Phase 2 (core types, agent system)

## Goal

`.bluecode/rules/`와 `.bluecode/docs/` 안의 마크다운 파일을 파싱·인덱싱하여,
에이전트가 코드 리뷰 시 관련 팀 규칙을 검색해 시스템 프롬프트에 주입하는 경량 RAG 파이프라인 구축.

## Constraints

- Docker, 외부 DB 절대 없음. Node.js 단일 프로세스
- Phase 1: fuse.js 텍스트 기반 퍼지 검색 (벡터 임베딩은 Phase 2에서)
- 의존성 최소화 — fuse.js(이미 설치됨) + Node.js fs만 사용
- 기존 `packages/core/src/rag/` 스텁 코드를 본격 구현으로 교체

## Architecture Impact

- **Layers affected**: Types, Core (rag 모듈)
- **New packages**: 없음 — `@bluecode/core` 내부 확장
- **Breaking changes**: 기존 rag 스텁(chunker, indexer, retriever) 전면 교체
- **Integration point**: `rag-retriever` 에이전트 → retriever.ts 호출 → 시스템 프롬프트 주입

```
.bluecode/rules/*.md  ──┐
.bluecode/docs/*.md   ──┤──→ indexer ──→ fuse.js index (in-memory)
                        │       ↑
                        │   chunker (heading 기준 분할)
                        │
diff summary ──→ retriever ──→ top-K chunks ──→ "[Team Convention Context]"
                                                      ↓
                                              code-reviewer systemPrompt
```

---

## File 1: `packages/core/src/rag/types.ts` (NEW)

### Types & Schemas

```typescript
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
  estimatedTokens: z.number().int().nonneg(),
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
```

### Design Decisions

| 결정 | 이유 |
|------|------|
| Zod 스키마 + `z.infer<>` | 프로젝트 컨벤션 (DRY, 경계 파싱) |
| `estimatedTokens`를 chars/4로 근사 | tiktoken 의존성 제거. Phase 2에서 정밀 토크나이저 도입 가능 |
| `headingDepth: 0` 허용 | heading 없는 파일 서두 텍스트나 YAML frontmatter 영역 처리 |
| `score` 범위 0~1 | fuse.js 네이티브 스코어링과 동일 |

---

## File 2: `packages/core/src/rag/chunker.ts`

### Interface

```typescript
import type { Chunk } from './types.js';

export interface ChunkerOptions {
  /** 청크 최대 문자 수 (≈500 토큰). 기본 2000 */
  maxChunkChars: number;
}

/**
 * 마크다운 텍스트를 heading 기준으로 의미 단위 분할.
 * 각 heading 섹션이 하나의 청크가 되며, maxChunkChars 초과 시 추가 분할.
 */
export function chunkMarkdown(
  content: string,
  filePath: string,
  options?: Partial<ChunkerOptions>,
): Chunk[];
```

### Core Logic (Pseudocode)

```
function chunkMarkdown(content, filePath, options):
  maxChars = options?.maxChunkChars ?? 2000
  lines = content.split('\n')
  chunks = []
  currentChunk = { heading: fileName, depth: 0, lines: [], startLine: 1 }

  for each (line, index) in lines:
    headingMatch = line.match(/^(#{1,6})\s+(.+)/)

    if headingMatch:
      // 현재 청크 저장 (비어있지 않으면)
      if currentChunk.lines.length > 0:
        flushChunk(currentChunk) → chunks

      // 새 청크 시작
      currentChunk = {
        heading: headingMatch[2],
        depth: headingMatch[1].length,
        lines: [line],
        startLine: index + 1
      }
    else:
      currentChunk.lines.push(line)

  // 마지막 청크 저장
  flushChunk(currentChunk) → chunks

  return chunks

function flushChunk(chunk):
  text = chunk.lines.join('\n').trim()
  if text.length == 0: return  // 빈 청크 무시

  if text.length <= maxChars:
    return [makeChunk(text, chunk)]

  // 초과 시 단락 경계(\n\n)로 추가 분할
  paragraphs = text.split(/\n\n+/)
  subChunks = []
  buffer = ""
  bufferStartLine = chunk.startLine

  for each paragraph in paragraphs:
    if (buffer + paragraph).length > maxChars AND buffer != "":
      subChunks.push(makeChunk(buffer, chunk, bufferStartLine))
      buffer = paragraph
      bufferStartLine = (현재 줄 계산)
    else:
      buffer += (buffer ? "\n\n" : "") + paragraph

  if buffer:
    subChunks.push(makeChunk(buffer, chunk, bufferStartLine))

  return subChunks

function makeChunk(text, meta, startLine?):
  return {
    filePath,
    heading: meta.heading,
    headingDepth: meta.depth,
    content: text,
    startLine: startLine ?? meta.startLine,
    endLine: startLine + countLines(text) - 1,
    estimatedTokens: Math.ceil(text.length / 4),
  }
```

### Edge Cases

| 케이스 | 처리 |
|--------|------|
| heading 없는 마크다운 | `heading = fileName`, `headingDepth = 0`으로 단일 청크 생성 |
| 빈 파일 | 빈 배열 반환 (빈 청크 생성 안 함) |
| 2000자 초과 섹션 | 단락(`\n\n`) 경계로 추가 분할. 단락 자체가 2000자 초과 시 그대로 유지 (잘림 방지) |
| YAML frontmatter (`---`) | heading이 아니므로 파일 서두 청크에 포함. depth=0 |
| 코드 블록 내 `#` | 정규식이 줄 시작 `#`만 매치하므로 코드 블록 내부도 heading으로 인식될 수 있음 → Phase 2에서 코드 블록 스킵 로직 추가 예정 |
| 연속 heading (내용 없음) | 빈 청크는 `flushChunk`에서 무시됨 |

---

## File 3: `packages/core/src/rag/indexer.ts`

### Interface

```typescript
import type { Chunk, IndexedDocument, RetrieverConfig } from './types.js';

export interface RagIndex {
  /** 인덱싱된 문서 목록 */
  readonly documents: ReadonlyArray<IndexedDocument>;
  /** 전체 청크의 flat 목록 (fuse.js 검색 대상) */
  readonly chunks: ReadonlyArray<Chunk>;
  /** 인덱스 생성 시각 */
  readonly createdAt: string;
}

/**
 * 지정된 디렉토리들을 순회하며 .md 파일을 파싱·청킹·인덱싱.
 * @param projectRoot - 프로젝트 루트 디렉토리 절대 경로
 * @param config - 인덱싱할 디렉토리 목록 등 설정
 * @returns 메모리 내 인덱스 (파일 저장 없음)
 */
export function buildIndex(
  projectRoot: string,
  config?: Partial<RetrieverConfig>,
): Promise<RagIndex>;

/**
 * 단일 문서를 인덱싱 (테스트 및 증분 업데이트용).
 */
export function indexSingleDocument(
  filePath: string,
  content: string,
): IndexedDocument;
```

### Core Logic (Pseudocode)

```
async function buildIndex(projectRoot, config):
  directories = config?.directories ?? ['.bluecode/rules', '.bluecode/docs']
  documents = []
  allChunks = []

  for each dir in directories:
    fullPath = path.resolve(projectRoot, dir)

    if not exists(fullPath):
      continue  // 빈 폴더나 없는 폴더 — 에러 아님, 스킵

    files = await readdir(fullPath, { recursive: true })
    mdFiles = files.filter(f => f.endsWith('.md'))

    for each file in mdFiles:
      content = await readFile(path.join(fullPath, file), 'utf-8')

      // 거대한 파일 보호 (50KB 초과 시 경고 로그 + 처리 계속)
      if content.length > 50_000:
        logger.warn('Large file detected', { file, size: content.length })

      doc = indexSingleDocument(path.join(fullPath, file), content)
      documents.push(doc)
      allChunks.push(...doc.chunks)

  return {
    documents,
    chunks: allChunks,
    createdAt: new Date().toISOString(),
  }

function indexSingleDocument(filePath, content):
  chunks = chunkMarkdown(content, filePath)
  return {
    filePath,
    fileName: path.basename(filePath),
    chunks,
    indexedAt: new Date().toISOString(),
  }
```

### Edge Cases

| 케이스 | 처리 |
|--------|------|
| 디렉토리 존재하지 않음 | `continue`로 스킵. 에러 throw 안 함 |
| `.md` 아닌 파일 | 필터링으로 무시 (`.txt`, `.yaml` 등) |
| 빈 디렉토리 | `documents = []` → 빈 인덱스 반환 |
| 50KB 초과 파일 | 경고 로그 후 정상 처리 (청킹이 알아서 분할) |
| 심볼릭 링크 | `readdir`의 기본 동작 따름 (resolve됨) |
| 파일 읽기 권한 없음 | try/catch로 개별 파일 에러 → 로그 후 스킵, 전체 인덱스 빌드 계속 |
| 하위 디렉토리 | `recursive: true`로 중첩 폴더 내 `.md` 파일도 포함 |

---

## File 4: `packages/core/src/rag/retriever.ts`

### Interface

```typescript
import type { RetrievalResult, RetrieverConfig } from './types.js';
import type { RagIndex } from './indexer.js';

export interface Retriever {
  /** 쿼리에 매칭되는 top-K 청크 반환 */
  search(query: string, topK?: number): RetrievalResult[];
  /** 검색 결과를 시스템 프롬프트 주입용 포맷으로 조립 */
  formatAsContext(results: RetrievalResult[]): string;
  /** 쿼리 → 검색 → 포맷을 한 번에 수행 (편의 메서드) */
  retrieve(query: string, topK?: number): string;
}

/**
 * fuse.js 기반 retriever 생성.
 * @param index - buildIndex()로 생성된 메모리 내 인덱스
 * @param config - topK, scoreThreshold 등 설정
 */
export function createRetriever(
  index: RagIndex,
  config?: Partial<RetrieverConfig>,
): Retriever;
```

### Core Logic (Pseudocode)

```
function createRetriever(index, config):
  topK = config?.topK ?? 5
  threshold = config?.scoreThreshold ?? 0.4

  fuseInstance = new Fuse(index.chunks, {
    keys: [
      { name: 'content', weight: 0.6 },
      { name: 'heading', weight: 0.25 },
      { name: 'filePath', weight: 0.15 },
    ],
    threshold,
    includeScore: true,
    // fuse.js 기본 옵션: tokenize + 부분 매칭
    ignoreLocation: true,
    minMatchCharLength: 2,
  })

  return {
    search(query, k = topK):
      results = fuseInstance.search(query)
      return results
        .slice(0, k)
        .map(r => ({
          chunk: r.item,
          score: r.score ?? 1,
        }))

    formatAsContext(results):
      if results.length === 0:
        return ""

      lines = ["[Team Convention Context]", ""]
      for each result in results:
        chunk = result.chunk
        source = `${chunk.filePath}:${chunk.startLine}-${chunk.endLine}`
        lines.push(`### ${chunk.heading} (${source})`)
        lines.push(chunk.content)
        lines.push("")  // 빈 줄 구분

      lines.push("[End of Convention Context]")
      return lines.join('\n')

    retrieve(query, k):
      results = this.search(query, k)
      return this.formatAsContext(results)
  }
```

### fuse.js 검색 키 가중치 설계

| 키 | 가중치 | 이유 |
|----|--------|------|
| `content` | 0.6 | 본문 내용이 가장 높은 의미적 관련성 |
| `heading` | 0.25 | 섹션 제목은 주제 매칭에 강력한 시그널 |
| `filePath` | 0.15 | 파일 경로에서 도메인 힌트 추출 (예: `typescript.md` → TS 관련) |

### Output Format 예시

```
[Team Convention Context]

### TypeScript Rules (.bluecode/rules/typescript.md:5-12)
- No `any` type. Use `unknown` and narrow with type guards or Zod parsing.
- No `as` type assertions without a comment explaining why it's safe.

### Error Handling (.bluecode/rules/architecture.md:18-25)
Cross-cutting concerns (auth, telemetry, feature flags) MUST flow through the `Providers` interface.

[End of Convention Context]
```

### Edge Cases

| 케이스 | 처리 |
|--------|------|
| 빈 인덱스 (청크 0개) | `search()` → 빈 배열, `formatAsContext()` → 빈 문자열 |
| 빈 쿼리 문자열 | fuse.js가 빈 배열 반환 → 빈 결과 |
| 매칭 결과 < topK | 있는 만큼만 반환 |
| 모든 결과가 threshold 초과 | fuse.js가 threshold 이상 결과를 자동 필터링 |
| 매우 긴 쿼리 (diff 전체) | fuse.js 성능은 문서 수에 선형. 청크 수 수백 개 수준이면 <10ms |

---

## Integration Plan: `rag-retriever` Agent

기존 `packages/core/src/agents/rag-retriever.ts` 스텁을 실제 파이프라인과 연결:

```typescript
// rag-retriever.ts — execute() 내부
async execute(input: unknown): Promise<AgentResult> {
  const startedAt = Date.now();

  // 1. input에서 diff summary 추출
  const { diffSummary, projectRoot } = parsInput(input);

  // 2. 인덱스 빌드 (또는 캐시된 인덱스 재사용)
  const index = await buildIndex(projectRoot);

  // 3. 관련 규칙 검색
  const retriever = createRetriever(index);
  const context = retriever.retrieve(diffSummary);

  return {
    status: 'completed',
    output: { conventionContext: context },
    tokenUsage: { ... },
    durationMs: Date.now() - startedAt,
  };
}
```

### 인덱스 캐싱 전략

- Phase 1: 매 실행마다 `buildIndex()` 호출 (파일 수 적으므로 <100ms)
- Phase 2: 파일 mtime 비교로 변경된 파일만 재인덱싱
- Phase 3: `fs.watch`로 파일 변경 감지 → 증분 업데이트

---

## Testing Strategy

### Unit Tests (`__tests__/rag/`)

| 파일 | 테스트 항목 |
|------|-------------|
| `chunker.test.ts` | heading 분할, 빈 파일, 초과 청크 분할, YAML frontmatter, 연속 heading |
| `indexer.test.ts` | 디렉토리 순회, .md 필터링, 빈 폴더, 파일 에러 스킵 |
| `retriever.test.ts` | fuse.js 검색, topK 제한, 포맷 출력, 빈 인덱스 |

### Integration Test

```
Given: .bluecode/rules/에 typescript.md, architecture.md 존재
When:  "TypeScript any 타입 사용" 쿼리 검색
Then:  typescript.md의 "No `any` type" 관련 청크가 top-1 반환
And:   "[Team Convention Context]" 포맷으로 조립됨
```

---

## Migration from Stubs

현재 스텁 파일과 변경 범위:

| 파일 | 현재 상태 | 변경 |
|------|-----------|------|
| `rag/types.ts` | 없음 | **신규 생성** |
| `rag/chunker.ts` | 단순 문자열 슬라이싱 (7줄) | **전면 교체** — heading 기반 분할 |
| `rag/indexer.ts` | 단순 래퍼 (12줄) | **전면 교체** — fs 순회 + 청킹 |
| `rag/retriever.ts` | 기본 fuse 설정 (15줄) | **전면 교체** — 가중치 검색 + 포맷팅 |
| `rag/index.ts` | re-export | `types.ts` export 추가 |
| `agents/rag-retriever.ts` | 빈 스텁 | 파이프라인 연결 |

---

## Phase 2 확장 경로 (참고)

- **벡터 임베딩**: `@xenova/transformers`로 로컬 임베딩 → cosine similarity 검색
- **하이브리드 검색**: fuse.js (keyword) + vector (semantic) 결과 병합
- **정밀 토크나이저**: `tiktoken` 또는 `gpt-tokenizer`로 정확한 토큰 수 계산
- **증분 인덱싱**: 파일 mtime 캐시로 변경 파일만 재처리
- **코드 블록 인식**: 코드 블록 내 `#`을 heading으로 오인식하지 않도록 파서 개선
