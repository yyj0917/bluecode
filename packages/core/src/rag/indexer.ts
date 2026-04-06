import path from 'node:path';
import { chunkMarkdown } from './chunker.js';
import type { IndexedDocument, RetrieverConfig } from './types.js';

export interface RagIndex {
  readonly documents: ReadonlyArray<IndexedDocument>;
  readonly chunks: ReadonlyArray<import('./types.js').Chunk>;
  readonly createdAt: string;
}

export async function buildIndex(
  projectRoot: string,
  config?: Partial<RetrieverConfig>,
): Promise<RagIndex> {
  const { readdir, readFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');

  const directories = config?.directories ?? ['.bluecode/rules', '.bluecode/docs'];
  const documents: IndexedDocument[] = [];

  for (const dir of directories) {
    const fullPath = path.resolve(projectRoot, dir);

    if (!existsSync(fullPath)) {
      continue;
    }

    let files: string[];
    try {
      files = (await readdir(fullPath, { recursive: true })) as string[];
    } catch {
      continue;
    }

    const mdFiles = files.filter((f) => f.endsWith('.md'));

    for (const file of mdFiles) {
      const filePath = path.join(fullPath, file);
      try {
        const content = await readFile(filePath, 'utf-8');

        if (content.length > 50_000) {
          console.warn('[indexer] Large file detected — chunking may be slow', {
            file: filePath,
            sizeBytes: content.length,
          });
        }

        documents.push(indexSingleDocument(filePath, content));
      } catch (err) {
        console.warn('[indexer] Failed to read file — skipping', { file: filePath, err });
      }
    }
  }

  const allChunks = documents.flatMap((d) => d.chunks);

  return {
    documents,
    chunks: allChunks,
    createdAt: new Date().toISOString(),
  };
}

export function indexSingleDocument(filePath: string, content: string): IndexedDocument {
  const chunks = chunkMarkdown(content, filePath);
  return {
    filePath,
    fileName: path.basename(filePath),
    chunks,
    indexedAt: new Date().toISOString(),
  };
}
