import { createDeepAgent } from 'deepagents';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { ChatOpenAI } from '@langchain/openai';
import { Octokit } from 'octokit';

import * as z from 'zod';
import { createAgent, toolStrategy } from 'langchain';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { shQuote } from '../../utils.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';
import { getPrDiff } from '../../git.ts';

// System prompt for the conflict resolution agent
const conflictResolutionInstructions = `You are a headless coding agent running in a sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to resolve git merge conflicts in the codebase. The repository has been merged with main into a PR branch and there may be conflict markers (<<<<<<<, =======, >>>>>>>) in some files. You need to resolve these conflicts by editing the files to keep the correct changes, then stage the resolved files with git add. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

/**
 * Parses a GitHub pull request URL into its components.
 *
 * Supports URLs like:
 *   https://github.com/owner/repo/pull/123
 *   https://github.com/owner/repo/pull/123/
 */
function parsePrUrl(prUrl: string): { owner: string; repo: string; pullNumber: number } {
  const match = prUrl.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/);
  if (!match) {
    throw new Error(
      `Invalid GitHub PR URL: ${prUrl}. Expected format: https://github.com/owner/repo/pull/123`
    );
  }
  return {
    owner: match[1],
    repo: match[2],
    pullNumber: parseInt(match[3], 10),
  };
}

/**
 * Clones a repository into the target directory inside the sandbox.
 */
async function cloneRepository(
  sandbox: DockerSandboxSandbox,
  repoUrl: string,
  targetDir: string
): Promise<void> {
  const commandResponse = await sandbox.execute(`git clone ${repoUrl} ${targetDir}`);
  if (commandResponse.exitCode !== 0) {
    throw new Error(
      `Failed to clone repository. Exit code: ${commandResponse.exitCode}. Output: ${commandResponse.output}`
    );
  }
}

/**
 * Generates a commit title, message, and branch name based on a git diff using an LLM.
 * The original prompt (merge context) is appended to the commit message so it is preserved
 * in the commit description.
 */
async function generateCommitInformation(
  model: BaseLanguageModel,
  gitDiff: string,
  originalPrompt: string
): Promise<{ commitTitle: string; commitMessage: string; branchName: string }> {
  const zodSchema = z.object({
    commitTitle: z.string().describe('A concise and descriptive title for the commit.'),
    commitMessage: z
      .string()
      .describe('A detailed message explaining the changes made in the commit.'),
    branchName: z
      .string()
      .describe('The name of the branch to which the commit should be applied.'),
  });

  const agent = createAgent({
    model: model,
    responseFormat: toolStrategy(zodSchema),
    systemPrompt: `You are a headless coding agent. Your task is to generate a commit title and message based on the provided git diff. Please ensure that the commit title is concise and descriptive, and the commit message provides sufficient detail about the changes made.`,
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    {
      structuredResponse?: {
        commitTitle: string;
        commitMessage: string;
        branchName: string;
      } | null;
      messages?: unknown[];
    }
  >('generateCommitInformation', async (args) => agent.invoke(args));

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the git diff:\n\n${gitDiff}\n\nPlease provide a commit title, message, and branch name.`,
      },
    ],
  });

  console.log('Generated commit information:', result.structuredResponse);

  if (result.structuredResponse === undefined) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate commit information. The structured response is undefined.');
  }

  if (result.structuredResponse === null) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate commit information. The structured response is null.');
  }

  // Append the original prompt (merge context) to the commit message so it is preserved in the commit description.
  const commitMessageWithPrompt = `${result.structuredResponse.commitMessage}\n\n## Original Prompt\n\n${originalPrompt}`;

  return {
    commitTitle: result.structuredResponse.commitTitle,
    commitMessage: commitMessageWithPrompt,
    branchName: result.structuredResponse.branchName,
  };
}

/**
 * Updates the pull request title and description on GitHub after changes are pushed.
 * Regenerates the PR description to reflect the latest commit.
 * The original merge context is kept only in the commit description, not in the PR description.
 */
async function updatePrDescription(
  octokit: Octokit,
  owner: string,
  repo: string,
  pullNumber: number,
  commitTitle: string,
  commitMessage: string
): Promise<void> {
  const prBody = [
    `## Summary`,
    ``,
    commitMessage,
    ``,
    `## Changes`,
    ``,
    `This pull request was updated automatically by the headless coding agent after merging main into the PR branch.`,
  ].join('\n');

  await octokit.rest.pulls.update({
    owner,
    repo,
    pull_number: pullNumber,
    title: commitTitle,
    body: prBody,
  });

  console.log('Pull request title and description updated.');
}

/**
 * Runs the PR merge-main workflow:
 *  1. Parses the PR URL to get owner, repo, and pull number.
 *  2. Queries the GitHub API for the PR's head branch, head repo, and base branch.
 *  3. Clones the head repository into the sandbox.
 *  4. Checks out the PR's head branch.
 *  5. Fetches and merges the base branch (main) into the head branch.
 *  6. If conflicts occur, runs a deep agent to resolve them.
 *  7. Commits and pushes the merged result back to the PR's head branch.
 *
 * @param prUrl - GitHub pull request URL (e.g. https://github.com/owner/repo/pull/123)
 */
export async function runPrMergeMain(prUrl: string): Promise<void> {
  console.log('=== PR Merge Main Workflow ===');
  console.log(`PR URL: ${prUrl}`);

  // 1. Parse the PR URL
  const { owner, repo, pullNumber } = parsePrUrl(prUrl);
  console.log(`Parsed PR: ${owner}/${repo}#${pullNumber}`);

  // 2. Query the GitHub API for PR details
  const octokit = new Octokit({
    auth:
      process.env['GITHUB_TOKEN'] ||
      (() => {
        throw new Error('GITHUB_TOKEN environment variable is not set');
      })(),
  });

  console.log('Fetching pull request details from GitHub...');
  const prResponse = await octokit.rest.pulls.get({ owner, repo, pull_number: pullNumber });
  const pr = prResponse.data;

  const headRepoFull = pr.head.repo.full_name; // e.g. "fork-owner/repo" or "owner/repo"
  const headBranch = pr.head.ref;
  const headSha = pr.head.sha;
  const baseBranch = pr.base.ref; // usually "main"

  console.log(`Head repository: ${headRepoFull}`);
  console.log(`Head branch: ${headBranch}`);
  console.log(`Base branch: ${baseBranch}`);
  console.log(`Head SHA: ${headSha}`);

  const [headOwner, headRepoName] = headRepoFull.split('/');
  if (!headOwner || !headRepoName) {
    throw new Error(`Unexpected head repository full_name: ${headRepoFull}`);
  }

  // 3. Create the sandbox
  console.log('Creating sandbox...');
  const sandbox = await DockerSandboxSandbox.create({
    kit: await getSandboxKit(),
    allowedNetworks: await getSandboxNetworkUrls(),
  });
  console.log('Sandbox created.');

  try {
    const targetDir = '/home/agent/workspace/code';
    const cloneUrl = `https://github.com/${headOwner}/${headRepoName}.git`;

    console.log(`Cloning ${cloneUrl} into ${targetDir}...`);
    await cloneRepository(sandbox, cloneUrl, targetDir);
    console.log('Repository cloned successfully.');

    // 4. Checkout the PR's head branch
    console.log(`Checking out branch ${headBranch} at ${headSha}...`);
    const checkoutResponse = await sandbox.execute(
      `cd ${targetDir} && git checkout -b ${shQuote(headBranch)} ${shQuote(headSha)}`
    );
    if (checkoutResponse.exitCode !== 0) {
      const checkoutFallback = await sandbox.execute(
        `cd ${targetDir} && git checkout ${shQuote(headBranch)}`
      );
      if (checkoutFallback.exitCode !== 0) {
        throw new Error(
          `Failed to checkout branch ${headBranch}. Exit code: ${checkoutFallback.exitCode}. Output: ${checkoutFallback.output}`
        );
      }
    }
    console.log(`Checked out branch ${headBranch}.`);

    // Install dependencies after pulling code
    console.log(`Installing dependencies with npm ci in ${targetDir}...`);
    const npmCiResponse = await sandbox.execute(`cd ${targetDir} && npm ci`);
    if (npmCiResponse.exitCode !== 0) {
      console.error(`npm ci failed. Exit code: ${npmCiResponse.exitCode}`);
      console.error(`Output: ${npmCiResponse.output}`);
      throw new Error(`npm ci failed. Exit code: ${npmCiResponse.exitCode}`);
    }
    console.log('npm ci completed successfully.');

    // 5. Fetch base branch and merge it into the head branch
    console.log(`Fetching and merging ${baseBranch} into ${headBranch}...`);
    const fetchResponse = await sandbox.execute(
      `cd ${targetDir} && git fetch origin ${shQuote(baseBranch)}`
    );
    if (fetchResponse.exitCode !== 0) {
      console.warn(`Warning: git fetch failed. Output: ${fetchResponse.output}`);
    }

    const mergeResponse = await sandbox.execute(
      `cd ${targetDir} && git merge --no-ff origin/${shQuote(baseBranch)} -m "Merge branch '${baseBranch}' into ${headBranch}"`
    );

    if (mergeResponse.exitCode !== 0) {
      console.log(`Merge produced conflicts or failed. Output: ${mergeResponse.output}`);

      // Fetch PR diff and description for agent context
      console.log('Fetching PR diff and description for agent context...');
      const prDiff = await getPrDiff(octokit, owner, repo, baseBranch, headBranch);
      const prDescription = pr.body ?? '(no description provided)';

      // Check if there are unmerged paths (conflicts)
      const statusResponse = await sandbox.execute(`cd ${targetDir} && git status --porcelain`);
      console.log('Git status after merge attempt:', statusResponse.output);

      // 6. Run agent to resolve conflicts
      console.log('Running agent to resolve merge conflicts...');
      const llmWithCustomURL = new ChatOpenAI({
        model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        temperature: 1,
        topP: 0.95,
        maxCompletionTokens: 16384,
        configuration: {
          apiKey:
            process.env['NVIDIA_API_KEY'] ||
            (() => {
              throw new Error('NVIDIA_API_KEY environment variable is not set');
            })(),
          baseURL: 'https://integrate.api.nvidia.com/v1',
        },
      });

      const agent = createDeepAgent({
        model: llmWithCustomURL,
        memory: [`${targetDir}/AGENTS.md`],
        backend: sandbox,
        systemPrompt: conflictResolutionInstructions,
      });

      console.log('Invoking agent to resolve conflicts...');

      // Build the agent input with PR diff and description as context
      const agentContext = [
        `## Pull Request Context`,
        ``,
        `**PR URL:** ${prUrl}`,
        `**Head Branch:** ${headBranch}`,
        `**Base Branch:** ${baseBranch}`,
        ``,
        `### PR Description`,
        ``,
        prDescription,
        ``,
        `### PR Diff (base..head)`,
        ``,
        prDiff || '(no diff)',
        ``,
        `### Task`,
        ``,
        `Please resolve all merge conflicts in the repository at ${targetDir}. The repository has been merged with ${baseBranch} into ${headBranch} and there are conflict markers in some files. Edit the files to resolve all conflicts, then stage the resolved files with git add.`,
      ].join('\n');

      const tracedStream = await traceAgent<
        { messages: { role: string; content: string }[] },
        unknown
      >('deepAgentResearch', async (args) => {
        const chunks: unknown[] = [];
        for await (const chunk of await agent.stream(args, { streamMode: 'updates' })) {
          chunks.push(chunk);
          console.log('Received chunk:', chunk);
        }
        return chunks;
      });

      await tracedStream({
        messages: [
          {
            role: 'user',
            content: agentContext,
          },
        ],
      });

      // Stage resolved files
      const addResponse = await sandbox.execute(`cd ${targetDir} && git add -A`);
      if (addResponse.exitCode !== 0) {
        throw new Error(
          `Failed to stage resolved files. Exit code: ${addResponse.exitCode}. Output: ${addResponse.output}`
        );
      }

      // Commit the merge resolution
      const commitResponse = await sandbox.execute(
        `cd ${targetDir} && git commit -m "Merge branch '${baseBranch}' into ${headBranch}"`
      );
      if (commitResponse.exitCode !== 0) {
        throw new Error(
          `Failed to commit merge resolution. Exit code: ${commitResponse.exitCode}. Output: ${commitResponse.output}`
        );
      }

      console.log('Merge conflicts resolved and committed.');
    } else {
      console.log('Merge completed successfully without conflicts.');
    }

    // Generate commit information for the merge (includes original merge context in commit message)
    const llmWithCustomURL = new ChatOpenAI({
      model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      temperature: 1,
      topP: 0.95,
      maxCompletionTokens: 16384,
      configuration: {
        apiKey:
          process.env['NVIDIA_API_KEY'] ||
          (() => {
            throw new Error('NVIDIA_API_KEY environment variable is not set');
          })(),
        baseURL: 'https://integrate.api.nvidia.com/v1',
      },
    });

    const mergeContext = `Merge branch '${baseBranch}' into ${headBranch}`;

    // Get the diff of the merge commit to base commit message generation on
    const diffResponse = await sandbox.execute(`cd ${targetDir} && git diff HEAD~1 HEAD`);
    const gitDiff = diffResponse.output.trim();

    let commitTitle = mergeContext;
    let commitMessage = mergeContext;

    if (gitDiff) {
      const { commitTitle: generatedTitle, commitMessage: generatedMessage } =
        await generateCommitInformation(llmWithCustomURL, gitDiff, mergeContext);
      commitTitle = generatedTitle;
      commitMessage = generatedMessage;
      console.log('Generated commit title:', commitTitle);
      console.log('Generated commit message:', commitMessage);
    }

    // Amend the last commit (merge commit or conflict resolution commit) with the proper message
    const amendResponse = await sandbox.execute(
      `cd ${targetDir} && git commit --amend -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)}`
    );
    if (amendResponse.exitCode !== 0) {
      throw new Error(
        `Failed to amend commit. Exit code: ${amendResponse.exitCode}. Output: ${amendResponse.output}`
      );
    }
    console.log('Commit amended with proper title and message.');

    // 7. Push back to the head branch
    console.log(`Pushing changes to ${headBranch}...`);
    const pushResponse = await sandbox.execute(
      `cd ${targetDir} && git push origin ${shQuote(headBranch)}`
    );
    if (pushResponse.exitCode !== 0) {
      throw new Error(
        `Failed to push changes. Exit code: ${pushResponse.exitCode}. Output: ${pushResponse.output}`
      );
    }

    // 8. Update PR title and description on GitHub after changes are pushed
    await updatePrDescription(octokit, owner, repo, pullNumber, commitTitle, commitMessage);

    console.log(
      `Successfully merged ${baseBranch} into ${headBranch} and pushed to ${headOwner}/${headRepoName}.`
    );
  } catch (error) {
    console.error('=== PR MERGE MAIN WORKFLOW FAILED ===');
    console.error(error);
    console.error('\n=== DEBUG: The PR URL that was used ===');
    console.error(prUrl);
    console.error('=== END DEBUG ===\n');
    throw error;
  } finally {
    await sandbox.close();
  }
}
