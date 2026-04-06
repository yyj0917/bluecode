import path from 'node:path';
import type { Chunk } from './types.js';

export interface ChunkerOptions {
  /** 청크 최대 문자 수 (≈500 토큰). 기본 2000 */
  maxChunkChars: number;
}

const DEFAULT_MAX_CHUNK_CHARS = 2000;
const HEADING_REGEX = /^(#{1,6})\s+(.+)/;

interface RawSection {
  heading: string;
  headingDepth: number;
  lines: string[];
  startLine: number; // 1-based
}

/**
 * 마크다운 텍스트를 heading 기준으로 의미 단위 분할.
 * 각 heading 섹션이 하나의 청크가 되며, maxChunkChars 초과 시 추가 분할.
 */
export function chunkMarkdown(
  content: string,
  filePath: string,
  options?: Partial<ChunkerOptions>,
): Chunk[] {
  const maxChars = options?.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  const fileName = path.basename(filePath);

  if (content.trim().length === 0) {
    return [];
  }

  const lines = content.split('\n');
  const sections: RawSection[] = [];

  let current: RawSection = {
    heading: fileName,
    headingDepth: 0,
    lines: [],
    startLine: 1,
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const match = HEADING_REGEX.exec(line);

    if (match !== null) {
      // 현재 섹션 저장 (내용이 있으면)
      if (current.lines.length > 0) {
        sections.push(current);
      }
      // match[1], match[2]는 HEADING_REGEX의 필수 캡처 그룹이므로 항상 존재함
      const hashes = match[1] as string;
      const headingText = match[2] as string;
      // 새 섹션 시작
      current = {
        heading: headingText.trim(),
        headingDepth: hashes.length,
        lines: [line],
        startLine: i + 1, // 1-based
      };
    } else {
      current.lines.push(line);
    }
  }

  // 마지막 섹션 저장
  if (current.lines.length > 0) {
    sections.push(current);
  }

  // heading이 없는 경우: fileName 단일 섹션으로 처리됨 (위에서 처리됨)

  const chunks: Chunk[] = [];

  for (const section of sections) {
    const sectionChunks = flushSection(section, filePath, maxChars);
    chunks.push(...sectionChunks);
  }

  return chunks;
}

function flushSection(section: RawSection, filePath: string, maxChars: number): Chunk[] {
  const text = section.lines.join('\n').trim();

  if (text.length === 0) {
    return [];
  }

  if (text.length <= maxChars) {
    return [makeChunk(text, section, filePath, section.startLine)];
  }

  // 단락 경계(\n\n)로 추가 분할
  return splitByParagraphs(text, section, filePath, maxChars);
}

function splitByParagraphs(
  text: string,
  section: RawSection,
  filePath: string,
  maxChars: number,
): Chunk[] {
  const paragraphs = text.split(/\n\n+/);
  const subChunks: Chunk[] = [];
  let buffer = '';
  let bufferStartLine = section.startLine;
  let linesCounted = 0;

  for (const paragraph of paragraphs) {
    const candidate = buffer.length === 0 ? paragraph : `${buffer}\n\n${paragraph}`;

    if (candidate.length > maxChars && buffer.length > 0) {
      // 현재 버퍼를 청크로 저장
      subChunks.push(makeChunk(buffer, section, filePath, bufferStartLine));
      // 새 버퍼 시작: 이전 버퍼의 줄 수를 계산해서 startLine 갱신
      linesCounted += countLines(buffer) + 1; // +1 for the blank line separator
      bufferStartLine = section.startLine + linesCounted;
      buffer = paragraph;
    } else {
      buffer = candidate;
    }
  }

  if (buffer.length > 0) {
    subChunks.push(makeChunk(buffer, section, filePath, bufferStartLine));
  }

  return subChunks;
}

function makeChunk(text: string, section: RawSection, filePath: string, startLine: number): Chunk {
  const lineCount = countLines(text);
  return {
    filePath,
    heading: section.heading,
    headingDepth: section.headingDepth,
    content: text,
    startLine,
    endLine: startLine + lineCount - 1,
    estimatedTokens: Math.ceil(text.length / 4),
  };
}

function countLines(text: string): number {
  return text.split('\n').length;
}
