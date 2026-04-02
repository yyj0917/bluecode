import { access, mkdir, writeFile, appendFile, readFile } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export async function ensureDir(path: string): Promise<void> {
  try {
    await access(path);
  } catch {
    await mkdir(path, { recursive: true });
  }
}

export async function writeFileSafe(path: string, content: string): Promise<void> {
  await ensureDir(dirname(path));
  await writeFile(path, content, 'utf-8');
}

export function isGitRepo(cwd: string): boolean {
  return existsSync(join(cwd, '.git'));
}

export async function appendToGitignore(cwd: string, entry: string): Promise<void> {
  const gitignorePath = join(cwd, '.gitignore');
  try {
    await access(gitignorePath);
  } catch {
    await writeFile(gitignorePath, `${entry}\n`, 'utf-8');
    return;
  }

  const content = await readFile(gitignorePath, 'utf-8');
  if (!content.includes(entry)) {
    await appendFile(gitignorePath, `\n${entry}\n`, 'utf-8');
  }
}