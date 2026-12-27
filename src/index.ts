import { DockerSandboxSandbox } from './docker-sandbox-sandbox.ts';
import { ChatOpenAI } from '@langchain/openai';
import { Octokit } from 'octokit';

import { CodingAgent, researchInstructions } from './coding-agent.ts';

console.log('Obtaining user message...');

const Enquirer = (await import('enquirer')).default;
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

  const octokit = new Octokit({
    auth:
      process.env['GITHUB_TOKEN'] ||
      (() => {
        throw new Error('GITHUB_TOKEN environment variable is not set');
      })(),
  });

  const targetDir = '/home/agent/workspace/code';

  console.log(`Cloning repository into ${targetDir}...`);

  const agent = new CodingAgent({
    model: llmWithCustomURL,
    sandbox,
    octokit,
    targetDir,
    repoUrl: 'https://github.com/andrzejressel/ai-factory-ts.git',
    systemPrompt: researchInstructions,
    repoOwner: 'andrzejressel',
    repoName: 'ai-factory-ts',
    baseBranch: 'main',
  });

  await agent.run(userMessage);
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
