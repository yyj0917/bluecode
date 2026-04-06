import path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { buildIndex, RagIndex } from '../../rag/indexer.js';
import { createRetriever } from '../../rag/retriever.js';

describe('Retriever', () => {
  let index: RagIndex;
  const fixtureDir = path.resolve(__dirname, 'fixtures');

  beforeAll(async () => {
    index = await buildIndex(path.dirname(fixtureDir), {
      directories: ['fixtures'],
    });
  });

  it('should find relevant content by keyword', () => {
    const retriever = createRetriever(index);
    const results = retriever.search('section 1');
    
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].chunk.content).toContain('section 1');
    expect(results[0].score).toBeLessThan(0.4);
  });

  it('should return empty for empty query', () => {
    const retriever = createRetriever(index);
    const results = retriever.search('');
    expect(results).toHaveLength(0);
  });

  it('should respect topK parameter', () => {
    const retriever = createRetriever(index);
    const results = retriever.search('the', 1);
    expect(results).toHaveLength(1);
  });

  it('should handle irrelevant queries with low scores or no results', () => {
    const retriever = createRetriever(index, { scoreThreshold: 0.1 });
    const results = retriever.search('completely unrelated nonsense keyword');
    
    // With a strict threshold (0.1), it should probably return nothing
    expect(results.length).toBe(0);
  });

  it('should format output as a context string for LLM', () => {
    const retriever = createRetriever(index);
    const results = retriever.search('section 2');
    const context = retriever.formatAsContext(results);

    expect(context).toContain('[Team Convention Context]');
    expect(context).toContain('### Section 2');
    expect(context).toContain('content for section 2');
    expect(context).toContain('[End of Convention Context]');
  });
});
