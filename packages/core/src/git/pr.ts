import { Octokit } from '@octokit/rest';

export interface CreatePrOptions {
  token: string;
  owner: string;
  repo: string;
  title: string;
  body: string;
  head: string;
  base: string;
}

export async function createPullRequest(options: CreatePrOptions): Promise<string> {
  const octokit = new Octokit({ auth: options.token });
  const { data } = await octokit.rest.pulls.create({
    owner: options.owner,
    repo: options.repo,
    title: options.title,
    body: options.body,
    head: options.head,
    base: options.base,
  });
  return data.html_url;
}
