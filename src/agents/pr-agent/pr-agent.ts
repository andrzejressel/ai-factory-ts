import { createDeepAgent } from 'deepagents';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { ChatOpenAI } from '@langchain/openai';
import { Octokit } from 'octokit';

import * as z from 'zod';
import { createAgent, toolStrategy } from 'langchain';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { shQuote } from '../../utils.ts';
import { getGitDiff } from '../../git.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';
import { createPostgresCheckpointer } from '../../langgraph-postgres-checkpointer.ts';

// System prompt to steer the agent to execute a user-provided command on a PR branch
const prAgentInstructions = `You are a headless coding agent running in a sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to execute the user-provided command on the codebase that has been checked out from a pull request branch. Make the necessary changes to satisfy the command. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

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
 * Generates a commit title and message based on a git diff using an LLM.
 * The original prompt is appended to the commit message so it is preserved
 * in the commit description.
 */
async function generateCommitInformation(
  model: BaseLanguageModel,
  gitDiff: string,
  originalPrompt: string
): Promise<{ commitTitle: string; commitMessage: string }> {
  const zodSchema = z.object({
    commitTitle: z.string().describe('A concise and descriptive title for the commit.'),
    commitMessage: z
      .string()
      .describe('A detailed message explaining the changes made in the commit.'),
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
      } | null;
      messages?: unknown[];
    }
  >('generateCommitInformation', async (args) => agent.invoke(args));

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the git diff:\n\n${gitDiff}\n\nPlease provide a commit title and message.`,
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

  // Append the original prompt to the commit message so it is preserved in the commit description.
  const commitMessageWithPrompt = `${result.structuredResponse.commitMessage}\n\n## Original Prompt\n\n${originalPrompt}`;

  return {
    commitTitle: result.structuredResponse.commitTitle,
    commitMessage: commitMessageWithPrompt,
  };
}

/**
 * Fetches the full diff of a pull request (base..head) from GitHub.
 * Returns the combined patch/diff of all files changed in the PR.
 */
async function getPrDiff(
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
 * Generates a PR description based on the full PR diff using an LLM.
 */
async function generatePrDescription(model: BaseLanguageModel, prDiff: string): Promise<string> {
  const zodSchema = z.object({
    prDescription: z
      .string()
      .describe('A detailed description of the pull request based on the full diff.'),
  });

  const agent = createAgent({
    model: model,
    responseFormat: toolStrategy(zodSchema),
    systemPrompt: `You are a headless coding agent. Your task is to generate a pull request description based on the provided git diff of the entire pull request (base..head). The description should summarize what the PR does, what files were changed, and the overall purpose of the changes.`,
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    {
      structuredResponse?: {
        prDescription: string;
      } | null;
      messages?: unknown[];
    }
  >('generatePrDescription', async (args) => agent.invoke(args));

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the full git diff of the pull request (base..head):\n\n${prDiff}\n\nPlease provide a pull request description that summarizes the changes.`,
      },
    ],
  });

  console.log('Generated PR description:', result.structuredResponse);

  if (result.structuredResponse === undefined) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate PR description. The structured response is undefined.');
  }

  if (result.structuredResponse === null) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate PR description. The structured response is null.');
  }

  return result.structuredResponse.prDescription;
}

/**
 * Updates the pull request title and description on GitHub after changes are pushed.
 * Regenerates the PR description based on the full PR diff (base..head).
 */
async function updatePrDescription(
  model: BaseLanguageModel,
  octokit: Octokit,
  owner: string,
  repo: string,
  pullNumber: number,
  baseRef: string,
  headRef: string,
  commitTitle: string,
  commitMessage: string
): Promise<void> {
  // Fetch the full PR diff (base..head) to generate a description based on all changes
  const prDiff = await getPrDiff(octokit, owner, repo, baseRef, headRef);

  let prBody: string;
  if (prDiff.trim()) {
    const prDescription = await generatePrDescription(model, prDiff);
    prBody = [
      `## Summary`,
      ``,
      prDescription,
      ``,
      `## Changes`,
      ``,
      `This pull request was updated automatically by the headless coding agent.`,
    ].join('\n');
  } else {
    prBody = [
      `## Summary`,
      ``,
      commitMessage,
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
    title: commitTitle,
    body: prBody,
  });

  console.log('Pull request title and description updated.');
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
 * Runs the PR-based agent workflow:
 *  1. Parses the PR URL to get owner, repo, and pull number.
 *  2. Queries the GitHub API for the PR's head branch and head repository.
 *  3. Clones the head repository into the sandbox.
 *  4. Checks out and pulls the PR's head branch.
 *  5. Runs a deep agent with the user-provided command.
 *  6. Formats the code.
 *  7. Generates commit information from the git diff.
 *  8. Commits and pushes the changes back to the PR's head branch.
 *
 * @param prUrl - GitHub pull request URL (e.g. https://github.com/owner/repo/pull/123)
 * @param command - The command to pass to the agent
 */
export async function runPrAgent(prUrl: string, command: string): Promise<void> {
  console.log('=== PR Agent Workflow ===');
  console.log(`PR URL: ${prUrl}`);
  console.log(`Command: ${command}`);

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

  console.log(`Head repository: ${headRepoFull}`);
  console.log(`Head branch: ${headBranch}`);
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

    const checkpointer = createPostgresCheckpointer(
      process.env['POSTGRES_CONNECTION_STRING'] ||
        'postgresql://langgraph:langgraph@localhost:5432/langgraph'
    );

    console.log(`Cloning ${cloneUrl} into ${targetDir}...`);
    await cloneRepository(sandbox, cloneUrl, targetDir);
    console.log('Repository cloned successfully.');

    // 4. Checkout and pull the PR's head branch
    console.log(`Checking out branch ${headBranch} at ${headSha}...`);
    const checkoutResponse = await sandbox.execute(
      `cd ${targetDir} && git checkout -b ${shQuote(headBranch)} ${shQuote(headSha)} && git pull origin ${shQuote(headBranch)}`
    );
    if (checkoutResponse.exitCode !== 0) {
      // Fall back: branch may already exist locally or pull may fail if no remote tracking
      console.log(
        `Direct checkout/pull failed, trying plain checkout. Output: ${checkoutResponse.output}`
      );
      const checkoutFallback = await sandbox.execute(
        `cd ${targetDir} && git checkout ${shQuote(headBranch)}`
      );
      if (checkoutFallback.exitCode !== 0) {
        throw new Error(
          `Failed to checkout branch ${headBranch}. Exit code: ${checkoutFallback.exitCode}. Output: ${checkoutFallback.output}`
        );
      }
      const pullResponse = await sandbox.execute(
        `cd ${targetDir} && git pull origin ${shQuote(headBranch)}`
      );
      if (pullResponse.exitCode !== 0) {
        console.warn(
          `Warning: git pull failed (exit code ${pullResponse.exitCode}). Continuing with current state. Output: ${pullResponse.output}`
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

    // 5. Create and run the deep agent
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
      systemPrompt: prAgentInstructions,
      checkpointer,
    });

    console.log('Invoking agent with command...');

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
          content: command,
        },
      ],
    });

    // 6. Format code before commit
    console.log('Formatting code before commit...');
    const formatResponse = await sandbox.execute(`cd ${targetDir} && npm run format`);
    if (formatResponse.exitCode !== 0) {
      console.error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
      console.error(`Output: ${formatResponse.output}`);
      throw new Error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
    }
    console.log('Code formatted successfully.');

    // 7. Get git diff (throws if empty)
    const gitDiff = await getGitDiff(sandbox);
    console.log('Git diff after agent modifications:\n', gitDiff);

    // 8. Generate commit information (includes original prompt in commit message)
    const { commitTitle, commitMessage } = await generateCommitInformation(
      llmWithCustomURL,
      gitDiff,
      command
    );
    console.log('Generated commit title:', commitTitle);
    console.log('Generated commit message:', commitMessage);

    // 9. Commit and push back to the PR's head branch (existing branch, no new branch checkout)
    const commitResponse = await sandbox.execute(
      `cd ${targetDir} && git add . && git commit -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)} && git push origin ${shQuote(headBranch)}`
    );
    if (commitResponse.exitCode !== 0) {
      console.error(`Failed to commit and push changes. Exit code: ${commitResponse.exitCode}`);
      console.error(`Output: ${commitResponse.output}`);
      throw new Error(`Failed to commit and push changes. Exit code: ${commitResponse.exitCode}`);
    }

    // 10. Update PR title and description on GitHub after changes are pushed.
    // The PR description is based on the full PR diff (base..head).
    await updatePrDescription(
      llmWithCustomURL,
      octokit,
      owner,
      repo,
      pullNumber,
      pr.base.ref,
      headBranch,
      commitTitle,
      commitMessage
    );

    console.log(
      `Successfully committed and pushed to branch ${headBranch} on ${headOwner}/${headRepoName}.`
    );
  } catch (error) {
    console.error('=== PR AGENT WORKFLOW FAILED ===');
    console.error(error);
    console.error('\n=== DEBUG: The command that was used ===');
    console.error(command);
    console.error('=== END DEBUG ===\n');
    throw error;
  } finally {
    await sandbox.close();
  }
}
