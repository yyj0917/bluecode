import simpleGit from 'simple-git';
import type { DiffFile, DiffHunk, DiffFileStatus } from '../agents/types.js';

export async function getDiff(repoPath: string, base?: string): Promise<string> {
  const git = simpleGit(repoPath);
  if (base) {
    return git.diff([base, 'HEAD']);
  }
  return git.diff(['HEAD']);
}

export async function getStagedDiff(repoPath: string): Promise<string> {
  const git = simpleGit(repoPath);
  return git.diff(['--cached']);
}

// ─── parseDiff ────────────────────────────────────────────────────────────────

const DIFF_HEADER_REGEX = /^diff --git a\/.+? b\/(.+)$/;
const HUNK_HEADER_REGEX = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

interface FileSectionRaw {
  header: string;
  metaLines: string[];
  body: string;
}

function splitByDiffHeaders(raw: string): FileSectionRaw[] {
  const lines = raw.split('\n');
  const sections: FileSectionRaw[] = [];
  let currentHeader = '';
  let currentMeta: string[] = [];
  let bodyLines: string[] = [];
  let inBody = false;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (currentHeader) {
        sections.push({
          header: currentHeader,
          metaLines: currentMeta,
          body: bodyLines.join('\n'),
        });
      }
      currentHeader = line;
      currentMeta = [];
      bodyLines = [];
      inBody = false;
    } else if (currentHeader) {
      if (!inBody && line.startsWith('@@')) {
        inBody = true;
        bodyLines.push(line);
      } else if (!inBody) {
        currentMeta.push(line);
      } else {
        bodyLines.push(line);
      }
    }
  }

  if (currentHeader) {
    sections.push({ header: currentHeader, metaLines: currentMeta, body: bodyLines.join('\n') });
  }

  return sections;
}

function extractFilePath(header: string): string {
  const match = DIFF_HEADER_REGEX.exec(header);
  return match?.[1] ?? header;
}

function detectFileStatus(metaLines: string[]): DiffFileStatus {
  for (const line of metaLines) {
    if (line.startsWith('new file mode')) return 'added';
    if (line.startsWith('deleted file mode')) return 'deleted';
    if (line.startsWith('rename from') || line.startsWith('similarity index')) return 'renamed';
    if (line.startsWith('Binary files')) return 'binary';
  }
  return 'modified';
}

function parseHunks(body: string): DiffHunk[] {
  if (!body.trim()) return [];

  const hunks: DiffHunk[] = [];
  const lines = body.split('\n');
  let currentHunkLines: string[] = [];
  let currentMatch: RegExpExecArray | null = null;

  const flushHunk = (): void => {
    if (!currentMatch) return;

    const oldStart = parseInt(currentMatch[1]!, 10);
    const oldLines = currentMatch[2] !== undefined ? parseInt(currentMatch[2], 10) : 1;
    const newStart = parseInt(currentMatch[3]!, 10);
    const newLines = currentMatch[4] !== undefined ? parseInt(currentMatch[4], 10) : 1;
    const header = currentMatch[5]?.trim() ?? '';
    const content = currentHunkLines.join('\n');

    let additions = 0;
    let deletions = 0;
    for (const l of currentHunkLines) {
      if (l.startsWith('+')) additions++;
      else if (l.startsWith('-')) deletions++;
    }

    hunks.push({ oldStart, oldLines, newStart, newLines, header, content, additions, deletions });
  };

  for (const line of lines) {
    const match = HUNK_HEADER_REGEX.exec(line);
    if (match) {
      flushHunk();
      currentMatch = match;
      currentHunkLines = [line];
    } else if (currentMatch) {
      currentHunkLines.push(line);
    }
  }

  flushHunk();
  return hunks;
}

/**
 * raw unified diff를 파일 단위로 파싱.
 *
 * @param raw - git diff --cached 또는 git diff의 원시 출력
 * @returns 파일별로 분리된 DiffFile 배열. staged 변경이 없으면 빈 배열 반환.
 */
export function parseDiff(raw: string): DiffFile[] {
  if (raw.trim().length === 0) return [];

  const sections = splitByDiffHeaders(raw);
  if (sections.length === 0) return [];

  const result: DiffFile[] = [];

  for (const section of sections) {
    try {
      const filePath = extractFilePath(section.header);

      // 바이너리 파일 감지 (메타라인 또는 바디에서)
      const isBinary =
        section.metaLines.some((l) => l.startsWith('Binary files')) ||
        section.body.startsWith('Binary files');

      if (isBinary) {
        result.push({ filePath, status: 'binary', hunks: [], additions: 0, deletions: 0 });
        continue;
      }

      const status = detectFileStatus(section.metaLines);
      const hunks = parseHunks(section.body);
      const additions = hunks.reduce((sum, h) => sum + h.additions, 0);
      const deletions = hunks.reduce((sum, h) => sum + h.deletions, 0);

      result.push({ filePath, status, hunks, additions, deletions });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(`[parseDiff] 파싱 실패, 파일 스킵: ${section.header}`, err);
    }
  }

  return result;
}
