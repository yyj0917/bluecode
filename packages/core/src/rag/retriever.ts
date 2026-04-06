import Fuse from 'fuse.js';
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
export function createRetriever(index: RagIndex, config?: Partial<RetrieverConfig>): Retriever {
  const topK = config?.topK ?? 5;
  const threshold = config?.scoreThreshold ?? 0.4;

  const fuse = new Fuse(index.chunks, {
    keys: [
      { name: 'content', weight: 0.6 },
      { name: 'heading', weight: 0.25 },
      { name: 'filePath', weight: 0.15 },
    ],
    threshold,
    includeScore: true,
    ignoreLocation: true,
    minMatchCharLength: 2,
  });

  return {
    search(query: string, k: number = topK): RetrievalResult[] {
      if (query.length === 0) return [];
      return fuse
        .search(query)
        .slice(0, k)
        .map((r) => ({
          chunk: r.item,
          score: r.score ?? 1,
        }));
    },

    formatAsContext(results: RetrievalResult[]): string {
      if (results.length === 0) return '';

      const lines: string[] = ['[Team Convention Context]', ''];
      for (const result of results) {
        const { chunk } = result;
        const source = `${chunk.filePath}:${chunk.startLine}-${chunk.endLine}`;
        lines.push(`### ${chunk.heading} (${source})`);
        lines.push(chunk.content);
        lines.push('');
      }
      lines.push('[End of Convention Context]');
      return lines.join('\n');
    },

    retrieve(query: string, k?: number): string {
      const results = this.search(query, k);
      return this.formatAsContext(results);
    },
  };
}
