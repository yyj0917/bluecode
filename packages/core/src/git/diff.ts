import simpleGit from 'simple-git';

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
