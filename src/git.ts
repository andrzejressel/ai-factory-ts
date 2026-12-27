import type { ExecuteResponse } from 'deepagents';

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
