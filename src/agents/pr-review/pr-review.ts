import { createDeepAgent } from 'deepagents';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { createSharedModel } from '../../llm.ts';
import { Octokit } from 'octokit';

import { uuidv7 } from 'uuidv7';
import { shQuote, formatCode, installDependencies } from '../../utils.ts';
import { getPrDiff } from '../../git.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';
import { createPostgresCheckpointer } from '../../langgraph-postgres-checkpointer.ts';

// System prompt for the review agent - generates structured review comments
const prReviewInstructions = `You are a headless coding agent running in a sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to perform a thorough code review of the pull request changes.

You will be given:
1. The PR diff (base..head)
2. The PR description
3. Access to the full codebase at /home/agent/workspace/code

Your job is to:
1. Analyze the PR diff and the affected files in context
2. Identify issues, bugs, security vulnerabilities, performance problems, and code quality concerns
3. Provide a comprehensive review with specific, actionable comments

For each issue you find, provide:
- **File path** (relative to repository root)
- **Line number** (where the issue occurs)
- **Comment** (detailed explanation of the issue and suggested fix)
- **Severity** (one of: "low", "medium", "high", "critical")

Output your review findings in the LAST MESSAGE ONLY as a JSON array of objects with this exact structure:
[
  {
    "file": "path/to/file.ts",
    "line": 42,
    "comment": "Detailed explanation of the issue and suggested fix",
    "severity": "high"
  },
  ...
]

Do not include any other text in the final message. The final message must be valid JSON array only.`;

/**
 * Parses a GitHub pull request URL into its components.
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

export interface ReviewComment {
  file: string;
  line: number;
  comment: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
}

/**
 * Runs the PR review agent workflow:
 *  1. Parses the PR URL to get owner, repo, and pull number.
 *  2. Queries the GitHub API for the PR's head branch and head repository.
 *  3. Clones the head repository into the sandbox.
 *  4. Checks out and pulls the PR's head branch.
 *  5. Runs a deep agent to perform the code review.
 *  6. Parses the structured review output from the agent's final message.
 *  7. Prints the structured review to console.
 *
 * @param prUrl - GitHub pull request URL (e.g. https://github.com/owner/repo/pull/123)
 */
export async function runPrReviewAgent(prUrl: string): Promise<ReviewComment[]> {
  console.log('=== PR Review Agent Workflow ===');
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

  const headRepoFull = pr.head.repo.full_name;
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

    // 5. Create and run the deep agent
    const llmWithCustomURL = createSharedModel();

    const agent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: prReviewInstructions,
      checkpointer,
    });

    console.log('Invoking agent for code review...');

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
      `### Task`,
      ``,
      `Perform a thorough code review of this pull request. Analyze the changes for:
- Bugs and logic errors
- Security vulnerabilities
- Performance issues
- Code quality and maintainability concerns
- Missing tests or documentation
- Style and consistency issues

Output your findings as a JSON array in your FINAL message only.`,
    ].join('\n');

    const tracedStream = await traceAgent<
      { messages: { role: string; content: string }[] },
      unknown[]
    >('deepAgentPrReview', async (args) => {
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

    const streamResult = await tracedStream({
      messages: [
        {
          role: 'user',
          content: agentContext,
        },
      ],
    });

    // Extract the last message from the streamed chunks
    // The chunks contain updates with messages
    let lastMessage: { content: string } | null = null;

    for (const chunk of streamResult) {
      // Chunk structure: { [nodeName]: { messages: [...] } }
      if (typeof chunk === 'object' && chunk !== null) {
        for (const key of Object.keys(chunk)) {
          const update = (chunk as Record<string, unknown>)[key];
          if (typeof update === 'object' && update !== null && 'messages' in update) {
            const messages = (update as { messages: unknown[] }).messages;
            if (Array.isArray(messages) && messages.length > 0) {
              const msg = messages[messages.length - 1];
              if (typeof msg === 'object' && msg !== null && 'content' in msg) {
                lastMessage = msg as { content: string };
              }
            }
          }
        }
      }
    }

    if (!lastMessage || !lastMessage.content) {
      throw new Error('Agent did not produce any output');
    }

    // Parse the JSON from the last message
    let reviewComments: ReviewComment[];
    try {
      // Try to parse the content as JSON
      const content = lastMessage.content as string;
      // Find JSON array in the content (in case there's extra text)
      const jsonMatch = content.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        reviewComments = JSON.parse(jsonMatch[0]);
      } else {
        reviewComments = JSON.parse(content);
      }
    } catch (error) {
      console.error('Failed to parse review output as JSON:', error);
      console.error('Last message content:', lastMessage.content);
      throw new Error('Agent did not produce valid JSON review output');
    }

    // Validate the review comments structure
    for (const comment of reviewComments) {
      if (
        !comment.file ||
        typeof comment.line !== 'number' ||
        !comment.comment ||
        !comment.severity
      ) {
        throw new Error('Invalid review comment structure');
      }
      if (!['low', 'medium', 'high', 'critical'].includes(comment.severity)) {
        throw new Error(`Invalid severity: ${comment.severity}`);
      }
    }

    // Print the structured review to console
    console.log('\n=== PR REVIEW RESULTS ===');
    console.log(JSON.stringify(reviewComments, null, 2));
    console.log('=== END PR REVIEW ===\n');

    return reviewComments;
  } catch (error) {
    console.error('=== PR REVIEW AGENT WORKFLOW FAILED ===');
    console.error(error);
    throw error;
  } finally {
    await sandbox.close();
  }
}
