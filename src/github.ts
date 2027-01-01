import { Octokit } from 'octokit';

/** Creates an authenticated Octokit client using the `GITHUB_TOKEN` environment variable. */
function getOctokit(): Octokit {
  return new Octokit({
    auth:
      process.env['GITHUB_TOKEN'] ||
      (() => {
        throw new Error('GITHUB_TOKEN environment variable is not set');
      })(),
  });
}

/**
 * Options for fetching a file from a GitHub repository.
 */
export interface GetFileOptions {
  /** Repository owner (user or org) */
  owner: string;
  /** Repository name */
  repo: string;
  /** Path to the file within the repository */
  path: string;
  /** Git ref (branch name, tag, or commit SHA). Defaults to 'main'. */
  ref?: string;
}

/**
 * Fetches the contents of a file from a GitHub repository via the GitHub REST API.
 *
 * Works for external repositories (any owner/repo) without cloning the repo.
 * Requires a GITHUB_TOKEN environment variable for authentication.
 *
 * @param options - Repository owner, repo name, file path, and optional ref.
 * @returns The decoded file content as a string.
 *
 * @example
 * ```ts
 * const content = await getFileFromRepo({
 *   owner: 'andrzejressel',
 *   repo: 'ai-factory-ts',
 *   path: 'AGENTS.md',
 *   ref: 'main',
 * });
 * ```
 */
export async function getFileFromRepo(options: GetFileOptions): Promise<string> {
  const { owner, repo, path, ref = 'main' } = options;

  const octokit = getOctokit();

  const response = await octokit.rest.repos.getContent({
    owner,
    repo,
    path,
    ref,
  });

  // getContent returns either a single file or a directory listing.
  // For a file, data.content is base64-encoded and data.encoding is 'base64'.
  if (Array.isArray(response.data)) {
    throw new Error(`Path "${path}" in ${owner}/${repo}@${ref} is a directory, not a file.`);
  }

  const data = response.data as { content?: string; encoding?: string };

  const { content, encoding } = data;

  if (encoding === 'base64' && typeof content === 'string') {
    return Buffer.from(content, 'base64').toString('utf-8');
  }

  // Some API responses may already be decoded strings
  return typeof content === 'string' ? content : '';
}

/**
 * A pull request opened against a GitHub repository.
 */
export interface OpenPullRequest {
  /** Pull request number, e.g. `123`. */
  number: number;
  /** Pull request title. */
  title: string;
  /** Pull request URL, e.g. `https://github.com/owner/repo/pull/123`. */
  url: string;
  /** Head branch name. */
  headRef: string;
  /** Whether the pull request is a draft. */
  draft: boolean;
}

/**
 * Lists the open pull requests of a GitHub repository via the GitHub REST API.
 *
 * Requires a GITHUB_TOKEN environment variable for authentication.
 *
 * @param owner - Repository owner (user or org).
 * @param repo - Repository name.
 * @returns Open pull requests, newest first.
 */
export async function listOpenPullRequests(
  owner: string,
  repo: string
): Promise<OpenPullRequest[]> {
  const octokit = getOctokit();

  const response = await octokit.rest.pulls.list({
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });

  return response.data.map((pull) => ({
    number: pull.number,
    title: pull.title,
    url: pull.html_url,
    headRef: pull.head.ref,
    draft: pull.draft ?? false,
  }));
}

/**
 * An issue opened against a GitHub repository.
 */
export interface OpenIssue {
  /** Issue number, e.g. `123`. */
  number: number;
  /** Issue title. */
  title: string;
  /** Issue URL, e.g. `https://github.com/owner/repo/issues/123`. */
  url: string;
}

/**
 * Lists the open issues of a GitHub repository via the GitHub REST API.
 *
 * Pull requests are returned by the issues endpoint as well, so they are filtered
 * out to leave only real issues.
 *
 * Requires a GITHUB_TOKEN environment variable for authentication.
 *
 * @param owner - Repository owner (user or org).
 * @param repo - Repository name.
 * @returns Open issues, newest first.
 */
export async function listOpenIssues(owner: string, repo: string): Promise<OpenIssue[]> {
  const octokit = getOctokit();

  const response = await octokit.rest.issues.listForRepo({
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });

  return response.data
    .filter((issue) => !issue.pull_request)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      url: issue.html_url,
    }));
}
