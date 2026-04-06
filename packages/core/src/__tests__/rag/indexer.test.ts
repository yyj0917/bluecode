import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { buildIndex } from '../../rag/indexer.js';

describe('buildIndex', () => {
  const fixtureDir = path.resolve(__dirname, 'fixtures');

  it('should build index from .md files in directory', async () => {
    const index = await buildIndex(path.dirname(fixtureDir), {
      directories: ['fixtures'],
    });

    expect(index.documents.length).toBeGreaterThan(0);
    expect(index.chunks.length).toBeGreaterThan(0);
    
    const sampleDoc = index.documents.find(d => d.fileName === 'sample.md');
    expect(sampleDoc).toBeDefined();
    expect(sampleDoc?.chunks.length).toBe(3); // Title, Section 1, Section 2
  });

  it('should skip non-md files', async () => {
    const index = await buildIndex(path.dirname(fixtureDir), {
      directories: ['fixtures'],
    });

    const ignoredFile = index.documents.find(d => d.fileName === 'ignored.txt');
    expect(ignoredFile).toBeUndefined();
  });

  it('should handle empty or non-existent directories gracefully', async () => {
    const index = await buildIndex(path.dirname(fixtureDir), {
      directories: ['non-existent-dir'],
    });

    expect(index.documents).toHaveLength(0);
    expect(index.chunks).toHaveLength(0);
  });
});
