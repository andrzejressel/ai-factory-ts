import { createDeepAgent } from 'deepagents';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { createSharedModel } from '../../llm.ts';
import { Octokit } from 'octokit';

import { uuidv7 } from 'uuidv7';
import { shQuote, formatCode, installDependencies } from '../../utils.ts';
import { getGitDiff, getPrDiff, updatePrDescription } from '../../git.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';
import { createPostgresCheckpointer } from '../../langgraph-postgres-checkpointer.ts';
import { generateCommitInformationForExistingBranch } from '../../utils/generate-commit-info.ts';

// System prompt for the planning agent - read-only exploration and plan generation
const planningInstructions = `You are a planning agent running in a sandboxed environment. Your task is to explore the codebase and generate a detailed execution plan for the given task.

IMPORTANT: You are in PLANNING MODE ONLY. You must NOT make any modifications to the codebase. You can only:
- Read files (using the read tool)
- List directories (using the list tool)
- Execute read-only shell commands (like grep, find, cat, etc.)
- Search for patterns in the codebase

Your output should be a comprehensive plan that includes:
1. **Understanding of the task** - What needs to be accomplished
2. **Files to examine** - Key files/directories that need to be reviewed
3. **Proposed changes** - Specific modifications needed, with file paths
4. **Implementation steps** - Ordered list of steps to execute
5. **Potential risks/issues** - Any concerns or edge cases to consider

Format your response as a clear, structured plan that another agent can follow to implement the changes.`;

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
 *  5. Installs dependencies.
 *  6. Runs a PLANNING agent (read-only) to generate an execution plan.
 *  7. Runs the main deep agent with the command + generated plan.
 *  8. Formats the code.
 *  9. Generates commit information from the git diff.
 *  10. Commits and pushes the changes back to the PR's head branch.
 *  11. Updates PR title and description on GitHub.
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

  // Fetch the PR diff and description to provide as context to the agent
  console.log('Fetching PR diff and description for agent context...');
  const prDiff = await getPrDiff(octokit, owner, repo, pr.base.ref, headBranch);
  const prDescription = pr.body ?? '(no description provided)';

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
    await installDependencies(sandbox, targetDir);

    // ============ STEP 5: PLANNING PHASE ============
    console.log('=== PLANNING PHASE ===');
    console.log('Invoking planning agent (read-only exploration)...');

    const llmWithCustomURL = createSharedModel();

    const planningAgent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: planningInstructions,
      checkpointer,
    });

    const tracedPlanningStream = await traceAgent<
      { messages: { role: string; content: string }[] },
      unknown
    >('deepAgentPlanning', async (args) => {
      const chunks: unknown[] = [];
      for await (const chunk of await planningAgent.stream(args, {
        streamMode: 'updates',
        configurable: { thread_id: uuidv7() },
      })) {
        chunks.push(chunk);
        console.log('Received planning chunk:', chunk);
      }
      return chunks;
    });

    // Build the planning context with PR info
    const planningContext = [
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
      `### Task`,
      ``,
      command,
    ].join('\n');

    await tracedPlanningStream({
      messages: [
        {
          role: 'user',
          content: `Please explore the codebase and create a detailed execution plan for the following task:

${planningContext}

Remember: You are in PLANNING MODE ONLY. Do NOT make any modifications. Only explore and plan.`,
        },
      ],
    });

    console.log('=== PLANNING PHASE COMPLETE ===');

    // ============ STEP 6: EXECUTION PHASE ============
    console.log('=== EXECUTION PHASE ===');
    console.log('Invoking main agent with command and plan...');

    const agent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: prAgentInstructions,
      checkpointer,
    });

    const tracedStream = await traceAgent<
      { messages: { role: string; content: string }[] },
      unknown
    >('deepAgentResearch', async (args) => {
      const chunks: unknown[] = [];
      for await (const chunk of await agent.stream(args, {
        streamMode: 'updates',
        configurable: { thread_id: uuidv7() },
      })) {
        chunks.push(chunk);
        console.log('Received chunk:', chunk);
      }
      return chunks;
    });

    // Build the agent input with PR diff, description, and plan as context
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
      `### Task`,
      ``,
      command,
      ``,
      `### Execution Plan`,
      ``,
      `A planning agent has explored the codebase and created a detailed plan. Please execute this task following the plan. The plan was based on a read-only exploration of the codebase.`,
      ``,
      `**IMPORTANT**: The plan was generated by a separate planning agent. You have full read/write access to implement the changes.`,
    ].join('\n');

    await tracedStream({
      messages: [
        {
          role: 'user',
          content: agentContext,
        },
      ],
    });

    await formatCode(sandbox, targetDir);

    // 6. Get git diff (throws if empty)
    const gitDiff = await getGitDiff(sandbox);
    console.log('Git diff after agent modifications:\n', gitDiff);

    // 7. Generate commit information (includes original prompt in commit message)
    const { commitTitle, commitMessage } = await generateCommitInformationForExistingBranch(
      llmWithCustomURL,
      gitDiff,
      command
    );
    console.log('Generated commit title:', commitTitle);
    console.log('Generated commit message:', commitMessage);

    // 8. Commit and push back to the PR's head branch (existing branch, no new branch checkout)
    const commitResponse = await sandbox.execute(
      `cd ${targetDir} && git add . && git commit -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)} && git push origin ${shQuote(headBranch)}`
    );
    if (commitResponse.exitCode !== 0) {
      console.error(`Failed to commit and push changes. Exit code: ${commitResponse.exitCode}`);
      console.error(`Output: ${commitResponse.output}`);
      throw new Error(`Failed to commit and push changes. Exit code: ${commitResponse.exitCode}`);
    }

    // 9. Update PR title and description on GitHub after changes are pushed.
    // The PR title and description are generated from the full PR diff (base..head).
    await updatePrDescription(
      llmWithCustomURL,
      octokit,
      owner,
      repo,
      pullNumber,
      pr.base.ref,
      headBranch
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
