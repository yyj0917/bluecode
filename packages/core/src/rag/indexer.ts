import { chunkText } from './chunker.js';

export interface IndexedDocument {
  id: string;
  path: string;
  content: string;
  chunks: string[];
}

export function indexDocument(id: string, path: string, content: string): IndexedDocument {
  return { id, path, content, chunks: chunkText(content) };
}
