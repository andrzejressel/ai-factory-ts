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

// System prompt for the agents-update agent
export const researchInstructions = `You are a headless coding agent running in sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to perform research and gather information as requested by the user. You should use the filesystem to store any relevant data you find, and you can execute shell commands to interact with the system. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

// Fixed prompt: instruct the agent to review the codebase and update AGENTS.md if required
export const agentsUpdatePrompt = `
You are tasked with reviewing the codebase at /home/agent/workspace/code and ensuring that all AGENTS.md files are up to date — this includes the root AGENTS.md and any nested AGENTS.md files under src/agents/*/.

Please do the following:

1. Read the current root AGENTS.md file.
2. Find and read all nested AGENTS.md files under src/agents/*/ (e.g. src/agents/research/AGENTS.md, src/agents/agents-update/AGENTS.md, src/agents/pr-agent/AGENTS.md, src/agents/pr-merge-main/AGENTS.md, src/agents/pr-fix-failed-actions/AGENTS.md).
3. Explore the codebase structure — list the src/ directory and any other relevant directories and files.
4. Read key source files (src/index.ts, src/pr-agent.ts, src/pr-main.ts, src/docker-sandbox-sandbox.ts, src/git.ts, src/utils.ts, package.json, tsconfig.json, vitest.config.ts, vitest.integration.config.ts) to understand what the project does and how it works.
5. Compare each AGENTS.md against the actual state of the codebase:
   - Are all key files listed with accurate descriptions?
   - Are the "Running Tests" instructions still correct?
   - Are there any new files, scripts, or dependencies that should be documented?
   - Are there any notes that are no longer accurate?
   - For nested AGENTS.md files: do they accurately describe their respective agent's entry point, purpose, behavior, and dependencies?
6. If any AGENTS.md is out of date, update it to reflect the current state of the codebase. Be concise but complete — follow the existing format (sections, tables, code blocks).
7. If all AGENTS.md files are already accurate, make no changes.

Only modify AGENTS.md files (root and nested under src/agents/*/). Do not change any other files.
`;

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

async function generateCommitInformation(
  model: BaseLanguageModel,
  gitDiff: string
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

  return result.structuredResponse;
}

/**
 * Creates a pull request on GitHub with the commit message as the PR description.
 * The original user prompt is kept only in the commit description, not in the PR description.
 */
async function createPullRequest(
  branchName: string,
  commitTitle: string,
  commitMessage: string
): Promise<void> {
  const repoOwner = 'andrzejressel';
  const repoName = 'ai-factory-ts';
  const baseBranch = 'main';

  const octokit = new Octokit({
    auth:
      process.env['GITHUB_TOKEN'] ||
      (() => {
        throw new Error('GITHUB_TOKEN environment variable is not set');
      })(),
  });

  const prBody = [
    `## Summary`,
    ``,
    commitMessage,
    ``,
    `## Changes`,
    ``,
    `This pull request was created automatically by the headless coding agent to update AGENTS.md.`,
    ``,
    `Branch: \`${branchName}\``,
    `Base: \`${baseBranch}\``,
  ].join('\n');

  const prResponse = await octokit.rest.pulls.create({
    owner: repoOwner,
    repo: repoName,
    title: commitTitle,
    head: branchName,
    base: baseBranch,
    body: prBody,
  });

  console.log('Pull request created:', prResponse.data.html_url);
}

/**
 * Runs the AGENTS.md update agent workflow:
 *  1. Creates a Docker sandbox
 *  2. Clones the repository into the sandbox
 *  3. Runs a deep agent with the AGENTS.md update prompt
 *  4. Generates commit information from the git diff
 *  5. Commits and pushes to a new branch
 *  6. Creates a pull request
 */
export async function runAgentsUpdateAgent(): Promise<void> {
  console.log('=== AGENTS.md Update Agent ===');
  console.log('Prompt: Review codebase and update AGENTS.md if required');

  async function main(): Promise<void> {
    console.log('Creating sandbox...');
    const sandbox = await DockerSandboxSandbox.create({
      kit: await getSandboxKit(),
      allowedNetworks: await getSandboxNetworkUrls(),
    });
    console.log('Sandbox created. Starting agent...');

    try {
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

      const targetDir = '/home/agent/workspace/code';

      const checkpointer = createPostgresCheckpointer(
        process.env['POSTGRES_CONNECTION_STRING'] ||
          'postgresql://langgraph:langgraph@localhost:5432/langgraph'
      );

      console.log(`Cloning repository into ${targetDir}...`);

      await cloneRepository(
        sandbox,
        'https://github.com/andrzejressel/ai-factory-ts.git',
        targetDir
      );

      console.log(`Repository cloned into ${targetDir}.`);

      const agent = createDeepAgent({
        model: llmWithCustomURL,
        memory: [
          `${targetDir}/AGENTS.md`,
          `${targetDir}/src/agents/research/AGENTS.md`,
          `${targetDir}/src/agents/agents-update/AGENTS.md`,
          `${targetDir}/src/agents/pr-agent/AGENTS.md`,
          `${targetDir}/src/agents/pr-merge-main/AGENTS.md`,
          `${targetDir}/src/agents/pr-fix-failed-actions/AGENTS.md`,
        ],
        backend: sandbox,
        systemPrompt: researchInstructions,
        checkpointer,
      });

      console.log('Invoking agent with AGENTS.md update prompt...');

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
            content: agentsUpdatePrompt,
          },
        ],
      });

      const gitDiff = await getGitDiff(sandbox);
      console.log('Git diff after agent modifications:\n', gitDiff);

      if (!gitDiff.trim()) {
        console.log('No changes detected. AGENTS.md is already up to date. Nothing to commit.');
        return;
      }

      const { commitTitle, commitMessage, branchName } = await generateCommitInformation(
        llmWithCustomURL,
        gitDiff
      );
      console.log('Generated commit title:', commitTitle);
      console.log('Generated commit message:', commitMessage);
      console.log('Generated branch name:', branchName);

      const trimmedBranchName = branchName.trim();

      const commandResponse1 = await sandbox.execute(
        `cd ${targetDir} && git checkout -b ${shQuote(trimmedBranchName)} && git add . && git commit -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)} && git push origin ${shQuote(trimmedBranchName)}`
      );
      if (commandResponse1.exitCode !== 0) {
        console.error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
        console.error(`Output: ${commandResponse1.output}`);
        throw new Error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
      }

      await createPullRequest(trimmedBranchName, commitTitle, commitMessage);
    } catch (error) {
      console.error('=== WORKFLOW FAILED ===');
      console.error(error);
      console.error('\n=== DEBUG: The prompt that was used ===');
      console.error(agentsUpdatePrompt);
      console.error('=== END DEBUG ===\n');
      throw error;
    } finally {
      await sandbox.close();
    }
  }

  main().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
