import { DockerSandboxSandbox } from './docker-sandbox-sandbox.ts';
import { Octokit } from 'octokit';

import * as z from 'zod';
import Enquirer from 'enquirer';
import { shQuote } from './utils.ts';
import { getGitDiff } from './git.ts';

import { LangChainAgentServices, generateCommitInformation } from './langchain/index.ts';
import { traceAgent } from './observability.ts';

// System prompt to steer the agent to be an expert researcher
const researchInstructions = `You are a headless coding agent running in sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to perform research and gather information as requested by the user. You should use the filesystem to store any relevant data you find, and you can execute shell commands to interact with the system. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

// const DirectoriesInfo = z.object({
//     directories: z.array(z.string()).describe("List of directories in the root directory"),
//     files: z.array(z.string()).describe("List of files in the root directory"),
// });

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
    `This pull request was created automatically by the headless coding agent based on the prompt above.`,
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

console.log('Obtaining user message...');

const response = await Enquirer.prompt({
  type: 'text',
  name: 'message',
  message: 'Enter your message (press Enter twice to submit, or Ctrl+C to cancel):',
  multiline: true,
});

const userMessage = (response as { message: string }).message;

console.log('Creating sandbox...');
const sandbox = await DockerSandboxSandbox.create({
  kit: 'docker.io/lohn/sbx-kit-nodejs:1.0.1',
});
console.log('Sandbox created. Starting agent.');

const services = new LangChainAgentServices(sandbox);

try {
  const targetDir = '/home/agent/workspace/code';

  console.log(`Cloning repository into ${targetDir}...`);

  await cloneRepository(sandbox, 'https://github.com/andrzejressel/ai-factory-ts.git', targetDir);

  console.log(`Installing dependencies with npm ci in ${targetDir}...`);
  const npmCiResponse = await sandbox.execute(`cd ${targetDir} && npm ci`);
  if (npmCiResponse.exitCode !== 0) {
    console.error(`npm ci failed. Exit code: ${npmCiResponse.exitCode}`);
    console.error(`Output: ${npmCiResponse.output}`);
    throw new Error(`npm ci failed. Exit code: ${npmCiResponse.exitCode}`);
  }
  console.log('npm ci completed successfully.');

  console.log(`Cloning repository into ${targetDir}...`);

  const agent = services.deepAgentFactory.createDeepAgent(researchInstructions, [
    `${targetDir}/AGENTS.md`,
  ]);

  console.log('Invoking agent with user-provided message...');

  const tracedStream = await traceAgent<{ messages: { role: string; content: string }[] }, unknown>(
    'deepAgentResearch',
    async (args) => {
      const chunks: unknown[] = [];
      const stream = await agent.stream(args);
      for await (const chunk of stream) {
        chunks.push(chunk);
        console.log('Received chunk:', chunk);
      }
      return chunks;
    }
  );

  await tracedStream({
    messages: [
      {
        role: 'user',
        content: userMessage,
      },
    ],
  });

  console.log('Formatting code before commit...');
  const formatResponse = await sandbox.execute(`cd /home/agent/workspace/code && npm run format`);
  if (formatResponse.exitCode !== 0) {
    console.error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
    console.error(`Output: ${formatResponse.output}`);
    throw new Error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
  }
  console.log('Code formatted successfully.');

  const gitDiff = await getGitDiff(sandbox);
  console.log('Git diff after agent modifications:\n', gitDiff);

  const { commitTitle, commitMessage, branchName } = await generateCommitInformation(
    services,
    gitDiff,
    true
  );
  console.log('Generated commit title:', commitTitle);
  console.log('Generated commit message:', commitMessage);

  const trimmedBranchName = (branchName ?? '').trim();
  console.log('Generated branch name:', trimmedBranchName);

  if (!trimmedBranchName) {
    throw new Error('Failed to generate commit information. The branch name is missing.');
  }

  if (trimmedBranchName.toLowerCase() === 'main') {
    throw new Error('Proposed branch name is "main". Refusing to commit directly to main.');
  }

  const commandResponse1 = await sandbox.execute(
    `cd /home/agent/workspace/code && git checkout -b ${shQuote(trimmedBranchName)} && git add . && git commit -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)} && git push origin ${shQuote(trimmedBranchName)}`
  );
  if (commandResponse1.exitCode !== 0) {
    console.error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
    console.error(`Output: ${commandResponse1.output}`);
    throw new Error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
  }

  await createPullRequest(trimmedBranchName, commitTitle, commitMessage, userMessage);
} catch (error) {
  console.error('=== WORKFLOW FAILED ===');
  console.error(error);
  console.error('\n=== DEBUG: The prompt that was used ===');
  console.error(userMessage);
  console.error('=== END DEBUG ===\n');
  throw error;
} finally {
  await sandbox.close();
}

//
// const agent2 = createAgent({
//     model: "ollama:gpt-oss:20b",
//     responseFormat: toolStrategy(DirectoriesInfo)
// })
//
// const result2 = await agent2.invoke({
//     messages: [
//         {role: "system", content: "Extract files and directories from following user message"},
//         {role: "user", content: result.messages[result.messages.length - 1].content}
//     ]
// })

// console.log(result2.structuredResponse);
