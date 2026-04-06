import { Octokit } from '@octokit/rest';
import simpleGit from 'simple-git';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// ─── Error Types ──────────────────────────────────────────────────────────────

export class PrConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrConfigError';
  }
}

export class PrApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'PrApiError';
  }
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CreatePrOptions {
  token: string;
  owner: string;
  repo: string;
  title: string;
  body: string;
  head: string;
  base: string;
}

export interface CreateDraftPrParams {
  title: string;
  body: string;
  branch: string;
  base?: string;
  owner?: string;
  repo?: string;
}

// ─── Internal: config.json 파싱 ───────────────────────────────────────────────

interface PartialConfig {
  apiKeys?: Record<string, string>;
  pr?: { draft?: boolean; labels?: string[] };
}

async function loadConfig(repoPath: string): Promise<PartialConfig> {
  const configPath = join(repoPath, '.bluecode', 'config.json');
  try {
    const raw = await readFile(configPath, 'utf-8');
    return JSON.parse(raw) as PartialConfig;
  } catch {
    return {};
  }
}

// ─── Internal: 토큰 해석 ──────────────────────────────────────────────────────

function resolveToken(config: PartialConfig): string {
  const raw = config.apiKeys?.['github'];

  if (raw) {
    // "${ENV_VAR}" 패턴 처리
    const envMatch = raw.match(/^\$\{(.+)\}$/);
    if (envMatch) {
      const value = process.env[envMatch[1]!];
      if (value) return value;
    } else if (!raw.startsWith('${')) {
      // 직접 토큰값
      return raw;
    }
  }

  // 환경변수 직접 조회
  const envToken = process.env['GITHUB_TOKEN'];
  if (envToken) return envToken;

  throw new PrConfigError(
    'GitHub 토큰을 찾을 수 없습니다. 다음 방법 중 하나를 사용하세요:\n' +
      '  1. 환경변수: export GITHUB_TOKEN=<token>\n' +
      '  2. .bluecode/config.json: { "apiKeys": { "github": "${GITHUB_TOKEN}" } }\n' +
      '  3. .bluecode/config.json: { "apiKeys": { "github": "<token>" } }',
  );
}

// ─── Internal: git remote 파싱 ───────────────────────────────────────────────

const GITHUB_REMOTE_REGEX = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/;

async function parseGitRemote(repoPath: string): Promise<{ owner: string; repo: string }> {
  const git = simpleGit(repoPath);
  let remoteUrl = '';

  try {
    const remotes = await git.getRemotes(true);
    const origin = remotes.find((r) => r.name === 'origin');
    remoteUrl = origin?.refs?.fetch ?? '';
  } catch {
    throw new PrConfigError('git remote 정보를 읽을 수 없습니다.');
  }

  const match = GITHUB_REMOTE_REGEX.exec(remoteUrl);
  if (!match) {
    throw new PrConfigError(
      `git remote origin을 파싱할 수 없습니다. GitHub 원격 주소가 아닐 수 있습니다: "${remoteUrl}"`,
    );
  }

  return { owner: match[1]!, repo: match[2]! };
}

async function resolveBaseBranch(repoPath: string): Promise<string> {
  const git = simpleGit(repoPath);
  try {
    const result = await git.revparse(['--abbrev-ref', 'origin/HEAD']);
    return result.trim().replace('origin/', '');
  } catch {
    return 'main';
  }
}

// ─── Internal: Octokit 에러 변환 ─────────────────────────────────────────────

function wrapOctokitError(err: unknown): never {
  const e = err as { status?: number; message?: string };
  if (e.status === 401) {
    throw new PrApiError('GitHub 인증 실패: 토큰이 유효하지 않습니다.', 401);
  }
  if (e.status === 403) {
    throw new PrApiError('GitHub 권한 없음: 해당 리포지토리에 PR을 생성할 권한이 없습니다.', 403);
  }
  if (e.status === 422) {
    throw new PrApiError(`GitHub API 오류 (422): ${e.message ?? 'Unprocessable Entity'}`, 422);
  }
  throw err;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** 저수준 PR 생성 — 모든 파라미터를 명시적으로 받음. */
export async function createPullRequest(options: CreatePrOptions): Promise<string> {
  const octokit = new Octokit({ auth: options.token });
  try {
    const { data } = await octokit.rest.pulls.create({
      owner: options.owner,
      repo: options.repo,
      title: options.title,
      body: options.body,
      head: options.head,
      base: options.base,
    });
    return data.html_url;
  } catch (err) {
    wrapOctokitError(err);
  }
}

/**
 * Draft PR 생성.
 *
 * - GitHub 토큰을 config.json 또는 GITHUB_TOKEN 환경변수에서 자동 해석.
 * - owner/repo를 생략하면 git remote origin URL에서 자동 추출.
 * - base를 생략하면 origin/HEAD 기본 브랜치로 결정.
 *
 * @throws {PrConfigError} 토큰 없음, git remote 파싱 실패
 * @throws {PrApiError} GitHub API 오류 (401/403/422 등)
 */
export async function createDraftPR(params: CreateDraftPrParams): Promise<{ url: string }> {
  const repoPath = process.cwd();
  const config = await loadConfig(repoPath);
  const token = resolveToken(config);

  let { owner, repo } = params;
  if (!owner || !repo) {
    const remote = await parseGitRemote(repoPath);
    owner = owner ?? remote.owner;
    repo = repo ?? remote.repo;
  }

  const base = params.base ?? (await resolveBaseBranch(repoPath));

  const octokit = new Octokit({ auth: token });
  try {
    const { data } = await octokit.rest.pulls.create({
      owner,
      repo,
      title: params.title,
      body: params.body,
      head: params.branch,
      base,
      draft: true,
    });
    return { url: data.html_url };
  } catch (err) {
    wrapOctokitError(err);
  }
}
