import type { ExecuteResponse } from 'deepagents';
import type { Octokit } from 'octokit';

export interface GitSandbox {
  execute(command: string): Promise<ExecuteResponse> | ExecuteResponse;
}

/**
 * Returns the git diff for the working directory.
 *
 * Stages all changes (including new/untracked files) with `git add -A` first,
 * because a plain `git diff` only shows changes to already-tracked files and
 * would omit entirely new files. After staging, `git diff --cached` shows the
 * full set of changes to be committed.
 */
export async function getGitDiff(
  sandbox: GitSandbox,
  workDir: string = '/home/agent/workspace/code'
): Promise<string> {
  const addResponse = await sandbox.execute(`cd ${workDir} && git add -A`);
  const addResult = await addResponse;
  if (addResult.exitCode !== 0) {
    throw new Error(
      `Failed to stage changes with 'git add -A'. Exit code: ${addResult.exitCode}\n${addResult.output}`
    );
  }

  const diffResponse = await sandbox.execute(`cd ${workDir} && git diff --cached`);
  const diffResult = await diffResponse;
  if (diffResult.exitCode !== 0) {
    throw new Error(
      `Failed to get git diff. Exit code: ${diffResult.exitCode}\n${diffResult.output}`
    );
  }

  if (!diffResult.output.trim()) {
    throw new Error('Git diff is empty. No changes to commit.');
  }

  return diffResult.output;
}

/**
 * Fetches the full diff of a pull request (base..head) from GitHub.
 * Returns the combined patch/diff of all files changed in the PR.
 */
export async function getPrDiff(
  octokit: Octokit,
  owner: string,
  repo: string,
  baseRef: string,
  headRef: string
): Promise<string> {
  const compareResponse = await octokit.rest.repos.compareCommits({
    owner,
    repo,
    base: baseRef,
    head: headRef,
  });

  const files = compareResponse.data.files ?? [];
  if (files.length === 0) {
    return '';
  }

  // Build a unified diff from the per-file patches
  const diffParts = files.map((file) => {
    const status = file.status ?? 'modified';
    const filename = file.filename ?? 'unknown';
    const patch = file.patch ?? '';
    return `diff --git a/${filename} b/${filename}\n${patch}`;
  });

  return diffParts.join('\n\n');
}
