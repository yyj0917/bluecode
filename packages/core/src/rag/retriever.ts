import Fuse from 'fuse.js';
import type { IndexedDocument } from './indexer.js';

export function createRetriever(documents: IndexedDocument[]) {
  const fuse = new Fuse(documents, {
    keys: ['content', 'chunks'],
    threshold: 0.4,
  });

  return {
    search(query: string): IndexedDocument[] {
      return fuse.search(query).map((r) => r.item);
    },
  };
}
