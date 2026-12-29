import { createDeepAgent } from 'deepagents';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { ChatOpenAI } from '@langchain/openai';
import { Octokit } from 'octokit';

import * as z from 'zod';
import { createAgent, toolStrategy } from 'langchain';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { shQuote } from '../../utils.ts';
import { getGitDiff, getPrDiff } from '../../git.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';

// System prompt to steer the agent to fix code based on failed CI logs
const fixFailedActionsInstructions = `You are a headless coding agent running in a sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to analyze logs from failed GitHub Actions workflow runs on a pull request and fix the code so that the checks pass. The repository has been checked out from the PR's head branch. You will be provided with the failed job logs. Please analyze the errors, make the necessary code changes to fix them, and ensure the fixes are correct. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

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
 * Updates the pull request title and description on GitHub after changes are pushed.
 * Regenerates the PR description to reflect the latest commit.
 * The original command is kept only in the commit description, not in the PR description.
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
    `This pull request was updated automatically by the headless coding agent based on the failed actions logs.`,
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
 * Fetches failed GitHub Actions workflow runs for a given commit SHA.
 * Returns workflow run IDs and their associated failed job IDs.
 */
async function getFailedWorkflowRuns(
  octokit: Octokit,
  owner: string,
  repo: string,
  headSha: string
): Promise<Array<{ runId: number; runName: string; runNumber: number }>> {
  console.log(`Fetching workflow runs for commit ${headSha}...`);

  // List workflow runs for the repo, filtered by the head SHA
  const runsResponse = await octokit.rest.actions.listWorkflowRunsForRepo({
    owner,
    repo,
    head_sha: headSha,
    per_page: 10,
  });

  const failedRuns: Array<{ runId: number; runName: string; runNumber: number }> = [];

  for (const run of runsResponse.data.workflow_runs) {
    if (run.status === 'completed' && run.conclusion === 'failure') {
      failedRuns.push({
        runId: run.id,
        runName: run.name ?? 'Unknown workflow',
        runNumber: run.run_number,
      });
      console.log(
        `Found failed workflow run: ${run.name ?? 'Unknown'} (run #${run.run_number}, id: ${run.id})`
      );
    }
  }

  return failedRuns;
}

/**
 * Fetches failed jobs for a given workflow run.
 * Returns job IDs and their names.
 */
async function getFailedJobsForRun(
  octokit: Octokit,
  owner: string,
  repo: string,
  runId: number
): Promise<Array<{ jobId: number; jobName: string }>> {
  console.log(`Fetching jobs for workflow run ${runId}...`);

  const jobsResponse = await octokit.rest.actions.listJobsForWorkflowRun({
    owner,
    repo,
    run_id: runId,
    per_page: 100,
  });

  const failedJobs: Array<{ jobId: number; jobName: string }> = [];

  for (const job of jobsResponse.data.jobs) {
    if (job.conclusion === 'failure' || job.conclusion === 'cancelled') {
      failedJobs.push({
        jobId: job.id,
        jobName: job.name ?? 'Unknown job',
      });
      console.log(`Found failed job: ${job.name ?? 'Unknown'} (id: ${job.id})`);
    }
  }

  return failedJobs;
}

/**
 * Downloads logs for a given job.
 * Returns the log content as a string.
 */
async function downloadJobLogs(
  octokit: Octokit,
  owner: string,
  repo: string,
  jobId: number
): Promise<string> {
  console.log(`Downloading logs for job ${jobId}...`);

  const logResponse = await octokit.rest.actions.downloadJobLogsForWorkflowRun({
    owner,
    repo,
    job_id: jobId,
  });

  // The response is a redirect; Octokit follows redirects automatically.
  // The log content is returned as a text/plain body.
  const logContent = logResponse.data as unknown as string;

  console.log(`Downloaded ${logContent.length} bytes of logs for job ${jobId}.`);
  return logContent;
}

/**
 * Runs the PR fix-failed-actions workflow:
 *  1. Parses the PR URL to get owner, repo, and pull number.
 *  2. Queries the GitHub API for the PR's head branch and head SHA.
 *  3. Fetches failed workflow runs and jobs for the PR's head commit.
 *  4. Downloads logs from failed jobs.
 *  5. Clones the head repository into the sandbox.
 *  6. Checks out the PR's head branch.
 *  7. Runs a deep agent with the failed logs to fix the code.
 *  8. Formats the code.
 *  9. Generates commit information from the git diff.
 * 10. Commits and pushes the changes back to the PR's head branch.
 *
 * @param prUrl - GitHub pull request URL (e.g. https://github.com/owner/repo/pull/123)
 */
export async function runPrFixFailedActions(prUrl: string): Promise<void> {
  console.log('=== PR Fix Failed Actions Workflow ===');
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

  console.log(`Head repository: ${headRepoFull}`);
  console.log(`Head branch: ${headBranch}`);
  console.log(`Head SHA: ${headSha}`);

  const [headOwner, headRepoName] = headRepoFull.split('/');
  if (!headOwner || !headRepoName) {
    throw new Error(`Unexpected head repository full_name: ${headRepoFull}`);
  }

  // 3. Find failed workflow runs and jobs for the head commit
  console.log('Searching for failed GitHub Actions workflow runs...');
  const failedRuns = await getFailedWorkflowRuns(octokit, owner, repo, headSha);

  if (failedRuns.length === 0) {
    console.log('No failed workflow runs found for this commit. Nothing to fix.');
    return;
  }

  // Collect all failed job logs
  const failedJobLogs: Array<{
    jobName: string;
    runName: string;
    runNumber: number;
    logs: string;
  }> = [];

  for (const run of failedRuns) {
    const failedJobs = await getFailedJobsForRun(octokit, owner, repo, run.runId);

    for (const job of failedJobs) {
      try {
        const logs = await downloadJobLogs(octokit, owner, repo, job.jobId);
        failedJobLogs.push({
          jobName: job.jobName,
          runName: run.runName,
          runNumber: run.runNumber,
          logs,
        });
      } catch (error) {
        console.warn(`Failed to download logs for job ${job.jobId} (${job.jobName}): ${error}`);
      }
    }
  }

  if (failedJobLogs.length === 0) {
    console.log('No failed job logs could be retrieved. Nothing to fix.');
    return;
  }

  console.log(`Retrieved logs from ${failedJobLogs.length} failed job(s).`);

  // Build the command for the agent from the failed logs
  let command = `The following GitHub Actions jobs failed on PR #${pullNumber} (${owner}/${repo}).\n\n`;
  command += `Head branch: ${headBranch}\nHead SHA: ${headSha}\n\n`;
  command += `Please analyze the error logs below and fix the code in the repository so that these checks pass.\n\n`;

  for (const jobLog of failedJobLogs) {
    command += `=== Job: ${jobLog.jobName} (Workflow: ${jobLog.runName}, Run #${jobLog.runNumber}) ===\n`;
    command += `\`\`\`\n${jobLog.logs}\n\`\`\`\n\n`;
  }

  command += `Make the necessary code changes to fix these failures. After fixing, verify your changes are correct.`;

  // Fetch the PR diff and description to provide as context to the agent
  console.log('Fetching PR diff and description for agent context...');
  const prDiff = await getPrDiff(octokit, owner, repo, pr.base.ref, headBranch);
  const prDescription = pr.body ?? '(no description provided)';

  // 4. Create the sandbox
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

    // 5. Checkout the PR's head branch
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

    // 6. Create and run the deep agent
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
      systemPrompt: fixFailedActionsInstructions,
    });

    console.log('Invoking agent with failed action logs...');

    // Build the agent input with PR diff and description as context
    const agentContext = [
      `## Pull Request Context`,
      ``,
      `**PR URL:** ${prUrl}`,
      `**Head Branch:** ${headBranch}`,
      `**Base Branch:** ${pr.base.ref}`,
      ``,
      `### PR Description`,
      ``,
      prDescription,
      ``,
      `### PR Diff (base..head)`,
      ``,
      prDiff || '(no diff)',
      ``,
      `### Task (Failed Actions Logs)`,
      ``,
      command,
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

    // 7. Format code before commit
    console.log('Formatting code before commit...');
    const formatResponse = await sandbox.execute(`cd ${targetDir} && npm run format`);
    if (formatResponse.exitCode !== 0) {
      console.error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
      console.error(`Output: ${formatResponse.output}`);
      throw new Error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
    }
    console.log('Code formatted successfully.');

    // 8. Get git diff (throws if empty)
    const gitDiff = await getGitDiff(sandbox);
    console.log('Git diff after agent modifications:\n', gitDiff);

    // 9. Generate commit information (includes original prompt in commit message)
    const { commitTitle, commitMessage } = await generateCommitInformation(
      llmWithCustomURL,
      gitDiff,
      command
    );
    console.log('Generated commit title:', commitTitle);
    console.log('Generated commit message:', commitMessage);

    // 10. Commit and push back to the PR's head branch
    const commitResponse = await sandbox.execute(
      `cd ${targetDir} && git add . && git commit -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)} && git push origin ${shQuote(headBranch)}`
    );
    if (commitResponse.exitCode !== 0) {
      console.error(`Failed to commit and push changes. Exit code: ${commitResponse.exitCode}`);
      console.error(`Output: ${commitResponse.output}`);
      throw new Error(`Failed to commit and push changes. Exit code: ${commitResponse.exitCode}`);
    }

    // 11. Update PR title and description on GitHub after changes are pushed
    await updatePrDescription(octokit, owner, repo, pullNumber, commitTitle, commitMessage);

    console.log(
      `Successfully committed and pushed to branch ${headBranch} on ${headOwner}/${headRepoName}.`
    );
  } catch (error) {
    console.error('=== PR FIX FAILED ACTIONS WORKFLOW FAILED ===');
    console.error(error);
    console.error('\n=== DEBUG: The PR URL that was used ===');
    console.error(prUrl);
    console.error('=== END DEBUG ===\n');
    throw error;
  } finally {
    await sandbox.close();
  }
}
