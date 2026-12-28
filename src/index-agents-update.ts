import { DockerSandboxSandbox } from './docker-sandbox-sandbox.ts';
import { Octokit } from 'octokit';

import { shQuote } from './utils.ts';
import { getGitDiff } from './git.ts';

import { LangChainAgentServices, generateCommitInformation } from './langchain/index.ts';
import { traceAgent } from './observability.ts';

// System prompt to steer the agent to be an expert researcher
const researchInstructions = `You are a headless coding agent running in sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to perform research and gather information as requested by the user. You should use the filesystem to store any relevant data you find, and you can execute shell commands to interact with the system. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

// Fixed prompt: instruct the agent to review the codebase and update AGENTS.md if required
const agentsUpdatePrompt = `
You are tasked with reviewing the codebase at /home/agent/workspace/code and ensuring that AGENTS.md is up to date.

Please do the following:

1. Read the current AGENTS.md file.
2. Explore the codebase structure — list the src/ directory and any other relevant directories and files.
3. Read key source files (src/index.ts, src/pr-agent.ts, src/pr-main.ts, src/docker-sandbox-sandbox.ts, src/git.ts, src/utils.ts, package.json, tsconfig.json, vitest.config.ts, vitest.integration.config.ts) to understand what the project does and how it works.
4. Compare the current AGENTS.md against the actual state of the codebase:
   - Are all key files listed with accurate descriptions?
   - Are the "Running Tests" instructions still correct?
   - Are there any new files, scripts, or dependencies that should be documented?
   - Are there any notes that are no longer accurate?
5. If AGENTS.md is out of date, update it to reflect the current state of the codebase. Be concise but complete — follow the existing format (sections, tables, code blocks).
6. If AGENTS.md is already accurate, make no changes.

Only modify AGENTS.md. Do not change any other files.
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

/**
 * Creates a pull request on GitHub that includes the original user prompt
 * in the PR description so reviewers know what task the agent was asked to do.
 */
async function createPullRequest(
  branchName: string,
  commitTitle: string,
  commitMessage: string,
  originalPrompt: string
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
    `## Original Prompt`,
    ``,
    `> ${originalPrompt.replace(/\n/g, '\n> ')}`,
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

console.log('=== AGENTS.md Update Agent ===');
console.log('Prompt: Review codebase and update AGENTS.md if required');

async function main(): Promise<void> {
  console.log('Creating sandbox...');
  const sandbox = await DockerSandboxSandbox.create({
    kit: 'docker.io/lohn/sbx-kit-nodejs:1.0.1',
  });
  console.log('Sandbox created. Starting agent...');

  const services = new LangChainAgentServices(sandbox);

  try {
    const targetDir = '/home/agent/workspace/code';

    console.log(`Cloning repository into ${targetDir}...`);

    await cloneRepository(sandbox, 'https://github.com/andrzejressel/ai-factory-ts.git', targetDir);

    console.log(`Repository cloned into ${targetDir}.`);

    const agent = services.deepAgentFactory.createDeepAgent(researchInstructions, [
      `${targetDir}/AGENTS.md`,
    ]);

    console.log('Invoking agent with AGENTS.md update prompt...');

    const tracedStream = await traceAgent<
      { messages: { role: string; content: string }[] },
      unknown
    >('deepAgentResearch', async (args) => {
      const chunks: unknown[] = [];
      const stream = await agent.stream(args);
      for await (const chunk of stream) {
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

    console.log('Formatting code before commit...');
    const formatResponse = await sandbox.execute(`cd ${targetDir} && npm run format`);
    if (formatResponse.exitCode !== 0) {
      console.error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
      console.error(`Output: ${formatResponse.output}`);
      throw new Error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
    }
    console.log('Code formatted successfully.');

    const gitDiff = await getGitDiff(sandbox);
    console.log('Git diff after agent modifications:\n', gitDiff);

    if (!gitDiff.trim()) {
      console.log('No changes detected. AGENTS.md is already up to date. Nothing to commit.');
      return;
    }

    const { commitTitle, commitMessage, branchName } = await generateCommitInformation(
      services,
      gitDiff,
      true
    );
    console.log('Generated commit title:', commitTitle);
    console.log('Generated commit message:', commitMessage);
    console.log('Generated branch name:', branchName);

    const trimmedBranchName = (branchName ?? '').trim();

    if (!trimmedBranchName) {
      throw new Error('Failed to generate commit information. The branch name is missing.');
    }

    const commandResponse1 = await sandbox.execute(
      `cd ${targetDir} && git checkout -b ${shQuote(trimmedBranchName)} && git add . && git commit -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)} && git push origin ${shQuote(trimmedBranchName)}`
    );
    if (commandResponse1.exitCode !== 0) {
      console.error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
      console.error(`Output: ${commandResponse1.output}`);
      throw new Error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
    }

    await createPullRequest(trimmedBranchName, commitTitle, commitMessage, agentsUpdatePrompt);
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
