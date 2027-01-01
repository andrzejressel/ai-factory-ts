import { createDeepAgent } from 'deepagents';
import { createAgent, toolStrategy } from 'langchain';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { createSharedModel } from '../../llm.ts';
import { Octokit } from 'octokit';

import { uuidv7 } from 'uuidv7';
import { shQuote, formatCode, installDependencies } from '../../utils.ts';
import { getPrDiff } from '../../git.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';
import { createPostgresCheckpointer } from '../../langgraph-postgres-checkpointer.ts';
import { runPrAgent } from '../pr-agent/pr-agent.ts';
import * as z from 'zod';

/** Maximum number of review → fix loops before giving up. */
const MAX_REVIEW_LOOPS = 5;

/** Severities that block a "passing" review (low severity is filtered out). */
const BLOCKING_SEVERITIES = new Set(['medium', 'high', 'critical']);

/**
 * Sanitizes a review comment's text so it can be safely embedded in a fix command
 * string passed to `runPrAgent`. Removes/replaces newlines and other characters
 * that could be used for prompt injection or command injection.
 */
function sanitizeCommentText(text: string): string {
  return text
    .replace(/\r\n/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\r/g, ' ')
    .replace(/[`$(){};|&<>]/g, '')
    .trim();
}

// Zod schema for structured review output
const reviewCommentsSchema = z.object({
  commentReviews: z.array(
    z.object({
      file: z.string().describe('Relative path from repository root'),
      line: z.number().int().positive().describe('Line number where the issue occurs'),
      comment: z.string().describe('Detailed explanation of the issue and suggested fix'),
      severity: z
        .enum(['low', 'medium', 'high', 'critical'])
        .describe('Severity level of the issue'),
    })
  ),
});

export interface ReviewComment {
  file: string;
  line: number;
  comment: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
}

// System prompt for the review agent - performs analysis and outputs findings in natural language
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

Output your review findings as a detailed natural language analysis in your FINAL message. Include all findings with file paths, line numbers, comments, and severity levels.`;

const extractorSystemPrompt = `You are an extraction agent. Your task is to parse the code review analysis from the previous agent and convert it into a structured JSON array of review comments.

Each review comment must have:
- file: string (relative path from repository root)
- line: number (line number where the issue occurs, positive integer)
- comment: string (detailed explanation of the issue and suggested fix)
- severity: "low" | "medium" | "high" | "critical"

Output ONLY the JSON array in your final message. No additional text.`;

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

/**
 * Extracts structured review comments from the review agent's natural language output.
 */
async function extractStructuredReview(
  model: ReturnType<typeof createSharedModel>,
  reviewAnalysis: string
): Promise<ReviewComment[]> {
  const agent = createAgent({
    model: model,
    responseFormat: toolStrategy(reviewCommentsSchema),
    systemPrompt: extractorSystemPrompt,
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    {
      structuredResponse?: { commentReviews: ReviewComment[] } | null;
      messages?: unknown[];
    }
  >('prReviewExtractor', async (args) =>
    agent.invoke(args, { configurable: { thread_id: uuidv7() } })
  );

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the code review analysis from the previous agent. Extract the review comments as a structured JSON array:\n\n${reviewAnalysis}`,
      },
    ],
  });

  if (result.structuredResponse === undefined) {
    console.error('Messages from extractor agent:', result.messages);
    throw new Error(
      'Failed to extract structured review comments. The structured response is undefined.'
    );
  }

  if (result.structuredResponse === null) {
    console.error('Messages from extractor agent:', result.messages);
    throw new Error(
      'Failed to extract structured review comments. The structured response is null.'
    );
  }

  return result.structuredResponse.commentReviews;
}

/**
 * Builds a command string for pr-agent from the list of review comments,
 * filtering out low severity issues.
 */
export function buildFixCommand(reviewComments: ReviewComment[]): string {
  const blockingComments = reviewComments.filter((c) => BLOCKING_SEVERITIES.has(c.severity));

  if (blockingComments.length === 0) {
    return '';
  }

  const lines = blockingComments.map(
    (c) => `- ${c.file}:${c.line} [${c.severity}] ${sanitizeCommentText(c.comment)}`
  );

  return [
    'Please fix the following code review issues found in the pull request:',
    '',
    ...lines,
    '',
    'Make the necessary code changes to resolve each issue. After fixing,',
    'ensure the code is formatted correctly and all tests pass.',
  ].join('\n');
}

/**
 * Filters out low severity issues, returning only medium/high/critical comments.
 */
export function filterBlockingIssues(reviewComments: ReviewComment[]): ReviewComment[] {
  return reviewComments.filter((c) => BLOCKING_SEVERITIES.has(c.severity));
}

/**
 * Runs the PR review agent workflow with a fix loop:
 *  1. Parses the PR URL to get owner, repo, and pull number.
 *  2. Queries the GitHub API for the PR's head branch and head repository.
 *  3. Clones the head repository into the sandbox.
 *  4. Checks out and pulls the PR's head branch.
 *  5. Runs a deep agent to perform the code review analysis (natural language).
 *  6. Runs an extractor agent to convert the analysis to structured output.
 *  7. Filters out low severity issues.
 *  8. If blocking issues remain, invokes pr-agent with the findings to fix them,
 *     then loops back to re-review.
 *  9. Repeats until no blocking issues remain or max loops reached.
 *  10. Prints the final structured review to console.
 *
 * @param prUrl - GitHub pull request URL (e.g. https://github.com/owner/repo/pull/123)
 * @returns The final list of blocking review comments (medium/high/critical severity only,
 * after fixes). Low severity issues are filtered out and not returned.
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

    // 5. Create and run the deep agent for code review analysis
    const llmWithCustomURL = createSharedModel();

    const reviewAgent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: prReviewInstructions,
      checkpointer,
      // No responseFormat - we want natural language output
    });

    // Review → fix loop
    let allReviewComments: ReviewComment[] = [];
    let blockingComments: ReviewComment[] = [];
    let loopCount = 0;
    let previousBlockingCount: number | null = null;

    do {
      loopCount++;
      console.log(`\n=== Review Loop ${loopCount}/${MAX_REVIEW_LOOPS} ===`);

      console.log('Invoking review agent for code review analysis...');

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

Output your findings as a detailed natural language analysis in your FINAL message. Include all findings with file paths, line numbers, comments, and severity levels.`,
      ].join('\n');

      const tracedReviewInvoke = await traceAgent<
        { messages: { role: string; content: string }[] },
        { messages?: unknown[] }
      >('deepAgentPrReview', async (args) =>
        reviewAgent.invoke(args, { configurable: { thread_id: uuidv7() } })
      );

      const reviewResult = await tracedReviewInvoke({
        messages: [
          {
            role: 'user',
            content: agentContext,
          },
        ],
      });

      // Get the last message content from the review agent
      const lastMessage = reviewResult.messages?.[reviewResult.messages.length - 1] as
        { content?: string } | undefined;
      const reviewAnalysis = lastMessage?.content ?? '';

      if (!reviewAnalysis) {
        console.error('Messages from review agent:', reviewResult.messages);
        throw new Error('Review agent did not produce any output.');
      }

      console.log('Review analysis generated. Now extracting structured comments...');

      // 6. Run the extractor agent to convert to structured output
      const reviewComments = await extractStructuredReview(llmWithCustomURL, reviewAnalysis);
      allReviewComments = reviewComments;

      // 7. Filter out low severity issues
      blockingComments = filterBlockingIssues(reviewComments);

      const lowCount = reviewComments.length - blockingComments.length;
      console.log(
        `Review found ${reviewComments.length} issue(s): ${blockingComments.length} blocking (medium/high/critical), ${lowCount} low severity (filtered out).`
      );

      if (blockingComments.length === 0) {
        console.log('✅ No blocking issues found. Review passes!');
        break;
      }

      if (loopCount >= MAX_REVIEW_LOOPS) {
        console.warn(
          `⚠️  Reached maximum review loops (${MAX_REVIEW_LOOPS}). ${blockingComments.length} blocking issue(s) remain.`
        );
        break;
      }

      // 8. Invoke pr-agent to fix the blocking issues
      const fixCommand = buildFixCommand(blockingComments);
      console.log(
        `\n=== Invoking PR Agent to fix ${blockingComments.length} blocking issue(s) ===`
      );
      try {
        await runPrAgent(prUrl, fixCommand);
      } catch (fixError) {
        console.error(
          `⚠️  PR Agent fix attempt failed in loop ${loopCount}: ${fixError instanceof Error ? fixError.message : String(fixError)}`
        );
        console.warn('Continuing to next review loop without pr-agent fixes.');
      }

      console.log(
        'PR agent fixes applied. Re-cloning and re-checking out branch for next review loop...'
      );

      // Re-clone and re-checkout to get the latest state after pr-agent pushed fixes
      await cloneRepository(sandbox, cloneUrl, targetDir);
      console.log('Repository re-cloned successfully.');

      const reCheckoutResponse = await sandbox.execute(
        `cd ${targetDir} && git checkout -b ${shQuote(headBranch)} ${shQuote(headSha)} && git pull origin ${shQuote(headBranch)}`
      );
      if (reCheckoutResponse.exitCode !== 0) {
        console.log(
          `Direct checkout/pull failed, trying plain checkout. Output: ${reCheckoutResponse.output}`
        );
        const reCheckoutFallback = await sandbox.execute(
          `cd ${targetDir} && git checkout ${shQuote(headBranch)}`
        );
        if (reCheckoutFallback.exitCode !== 0) {
          throw new Error(
            `Failed to checkout branch ${headBranch}. Exit code: ${reCheckoutFallback.exitCode}. Output: ${reCheckoutFallback.output}`
          );
        }
        const rePullResponse = await sandbox.execute(
          `cd ${targetDir} && git pull origin ${shQuote(headBranch)}`
        );
        if (rePullResponse.exitCode !== 0) {
          console.warn(
            `Warning: git pull failed (exit code ${rePullResponse.exitCode}). Continuing with current state. Output: ${rePullResponse.output}`
          );
        }
      }
      console.log(`Re-checked out branch ${headBranch}.`);

      await installDependencies(sandbox, targetDir);

      // No-progress detection: if blocking count hasn't decreased, break early
      if (previousBlockingCount !== null && blockingComments.length >= previousBlockingCount) {
        console.warn(
          `⚠️  No progress in review loop ${loopCount}: ${blockingComments.length} blocking issue(s) remain (same as previous loop). Breaking early.`
        );
        break;
      }
      previousBlockingCount = blockingComments.length;
    } while (true);

    // Print the final structured review to console
    console.log('\n=== FINAL PR REVIEW RESULTS ===');
    console.log(JSON.stringify(blockingComments, null, 2));
    console.log('=== END PR REVIEW ===\n');

    return blockingComments;
  } catch (error) {
    console.error('=== PR REVIEW AGENT WORKFLOW FAILED ===');
    console.error(error);
    throw error;
  } finally {
    await sandbox.close();
  }
}
