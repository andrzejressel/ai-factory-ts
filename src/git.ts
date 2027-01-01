import type { ExecuteResponse } from 'deepagents';
import { createAgent, toolStrategy } from 'langchain';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { Octokit } from 'octokit';
import * as z from 'zod';

import { traceAgent } from './observability.ts';

export interface GitSandbox {
  execute(command: string): Promise<ExecuteResponse> | ExecuteResponse;
}

/**
 * Stages all changes (`git add -A`) and returns the staged diff.
 *
 * Returns an empty string when there are no changes at all — callers that
 * require a non-empty diff should use `getGitDiff` instead.
 */
export async function getGitDiffOrEmpty(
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

  return diffResult.output;
}

/**
 * Returns the git diff for the working directory.
 *
 * Stages all changes (including new/untracked files) with `git add -A` first,
 * because a plain `git diff` only shows changes to already-tracked files and
 * would omit entirely new files. After staging, `git diff --cached` shows the
 * full set of changes to be committed.
 *
 * Throws when the diff is empty (there is nothing to commit).
 */
export async function getGitDiff(
  sandbox: GitSandbox,
  workDir: string = '/home/agent/workspace/code'
): Promise<string> {
  const diff = await getGitDiffOrEmpty(sandbox, workDir);

  if (!diff.trim()) {
    throw new Error('Git diff is empty. No changes to commit.');
  }

  return diff;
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

/**
 * Generates a PR title and description based on the full PR diff (base..head) using an LLM.
 */
async function generatePrTitleAndDescription(
  model: BaseLanguageModel,
  prDiff: string
): Promise<{ title: string; body: string }> {
  const zodSchema = z.object({
    title: z.string().describe('A concise and descriptive title for the pull request.'),
    body: z
      .string()
      .describe(
        'A detailed description of the pull request, summarizing what it does, what files were changed, and the overall purpose.'
      ),
  });

  const agent = createAgent({
    model: model,
    responseFormat: toolStrategy(zodSchema),
    systemPrompt: `You are a headless coding agent. Your task is to generate a pull request title and description based on the provided git diff of the entire pull request (base..head). The title should be concise and descriptive. The description should summarize what the PR does, what files were changed, and the overall purpose of the changes.`,
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    {
      structuredResponse?: { title: string; body: string } | null;
      messages?: unknown[];
    }
  >('generatePrTitleAndDescription', async (args) => agent.invoke(args));

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the full git diff of the pull request (base..head):\n\n${prDiff}\n\nPlease provide a pull request title and description that summarize the changes.`,
      },
    ],
  });

  console.log('Generated PR title and description:', result.structuredResponse);

  if (result.structuredResponse === undefined) {
    console.error('Messages from agent:', result.messages);
    throw new Error(
      'Failed to generate PR title and description. The structured response is undefined.'
    );
  }

  if (result.structuredResponse === null) {
    console.error('Messages from agent:', result.messages);
    throw new Error(
      'Failed to generate PR title and description. The structured response is null.'
    );
  }

  return {
    title: result.structuredResponse.title,
    body: result.structuredResponse.body,
  };
}

/**
 * Creates a pull request on GitHub with a temporary title and description,
 * then generates proper title and description from the full PR diff (base..head)
 * and updates the PR with them.
 *
 * Callers must ensure all changes are pushed before running this function.
 */
export async function createPullRequest(
  model: BaseLanguageModel,
  octokit: Octokit,
  owner: string,
  repo: string,
  headBranch: string,
  baseBranch: string,
  tempTitle: string,
  tempBody: string
): Promise<void> {
  // 1. Create PR with temporary title and description
  const prResponse = await octokit.rest.pulls.create({
    owner,
    repo,
    title: tempTitle,
    head: headBranch,
    base: baseBranch,
    body: tempBody,
  });

  const pullNumber = prResponse.data.number;
  console.log('Pull request created:', prResponse.data.html_url);

  // 2. Generate proper title and description from the full PR diff and update the PR
  await updatePrDescription(model, octokit, owner, repo, pullNumber, baseBranch, headBranch);
}

/**
 * Updates the pull request title and description on GitHub.
 * Generates both the title and description from the full PR diff (base..head),
 * so they reflect the actual PR content rather than any commit title/message.
 *
 * Callers must ensure all changes are pushed before running this function.
 */
export async function updatePrDescription(
  model: BaseLanguageModel,
  octokit: Octokit,
  owner: string,
  repo: string,
  pullNumber: number,
  baseRef: string,
  headRef: string
): Promise<void> {
  // Fetch the full PR diff (base..head) to generate title and description based on all changes
  const prDiff = await getPrDiff(octokit, owner, repo, baseRef, headRef);

  let title: string;
  let body: string;

  if (prDiff.trim()) {
    const { title: generatedTitle, body: generatedBody } = await generatePrTitleAndDescription(
      model,
      prDiff
    );
    title = generatedTitle;
    body = [
      `## Summary`,
      ``,
      generatedBody,
      ``,
      `## Changes`,
      ``,
      `This pull request was updated automatically by the headless coding agent.`,
    ].join('\n');
  } else {
    title = 'Update pull request';
    body = [
      `## Summary`,
      ``,
      `No changes detected in the pull request diff.`,
      ``,
      `## Changes`,
      ``,
      `This pull request was updated automatically by the headless coding agent.`,
    ].join('\n');
  }

  await octokit.rest.pulls.update({
    owner,
    repo,
    pull_number: pullNumber,
    title,
    body,
  });

  console.log('Pull request title and description updated.');
}
