import { Octokit } from 'octokit';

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

  const octokit = new Octokit({
    auth:
      process.env['GITHUB_TOKEN'] ||
      (() => {
        throw new Error('GITHUB_TOKEN environment variable is not set');
      })(),
  });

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
