import { createDeepAgent } from 'deepagents';
import type { BaseSandbox, ExecuteResponse } from 'deepagents';
import { ChatOpenAI } from '@langchain/openai';
import { Octokit } from 'octokit';

import * as z from 'zod';
import { createAgent, toolStrategy } from 'langchain';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { shQuote } from './utils.ts';
import { getGitDiff, type GitSandbox } from './git.ts';

// System prompt to steer the agent to be an expert researcher
export const researchInstructions = `You are a headless coding agent running in sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to perform research and gather information as requested by the user. You should use the filesystem to store any relevant data you find, and you can execute shell commands to interact with the system. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

export interface CodingAgentDependencies {
  model: BaseLanguageModel;
  sandbox: BaseSandbox & GitSandbox;
  octokit: Octokit;
  targetDir: string;
  repoUrl: string;
  systemPrompt: string;
  repoOwner: string;
  repoName: string;
  baseBranch: string;
}

/**
 * Headless coding agent that runs inside a Docker sandbox.
 *
 * All external dependencies (language model, sandbox, GitHub client) are injected
 * through the constructor so the class can be unit-tested in isolation.
 */
export class CodingAgent {
  private readonly model: BaseLanguageModel;
  private readonly sandbox: BaseSandbox & GitSandbox;
  private readonly octokit: Octokit;
  private readonly targetDir: string;
  private readonly repoUrl: string;
  private readonly systemPrompt: string;
  private readonly repoOwner: string;
  private readonly repoName: string;
  private readonly baseBranch: string;

  constructor(dependencies: CodingAgentDependencies) {
    this.model = dependencies.model;
    this.sandbox = dependencies.sandbox;
    this.octokit = dependencies.octokit;
    this.targetDir = dependencies.targetDir;
    this.repoUrl = dependencies.repoUrl;
    this.systemPrompt = dependencies.systemPrompt;
    this.repoOwner = dependencies.repoOwner;
    this.repoName = dependencies.repoName;
    this.baseBranch = dependencies.baseBranch;
  }

  /**
   * Runs the full coding agent workflow:
   * 1. Clones the repository into the sandbox
   * 2. Streams the user message through the deep agent
   * 3. Computes the git diff of agent modifications
   * 4. Generates commit title/message/branch from the diff
   * 5. Commits and pushes the changes
   * 6. Opens a pull request on GitHub
   */
  async run(userMessage: string): Promise<void> {
    await this.cloneRepository();

    const agent = createDeepAgent({
      model: this.model,
      memory: [`${this.targetDir}/AGENTS.md`],
      backend: this.sandbox,
      systemPrompt: this.systemPrompt,
    });

    console.log('Invoking agent with user-provided message...');

    for await (const chunk of await agent.stream(
      {
        messages: [
          {
            role: 'user',
            content: userMessage,
          },
        ],
      },
      {
        streamMode: 'updates',
      }
    )) {
      console.log('Received chunk:', chunk);
    }

    const gitDiff = await getGitDiff(this.sandbox);
    console.log('Git diff after agent modifications:\n', gitDiff);

    const { commitTitle, commitMessage, branchName } = await this.generateCommitInformation(
      gitDiff
    );
    console.log('Generated commit title:', commitTitle);
    console.log('Generated commit message:', commitMessage);
    console.log('Generated branch name:', branchName);

    const commandResponse = await this.sandbox.execute(
      `cd ${this.targetDir} && git checkout -b ${shQuote(branchName)} && git add . && git commit -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)} && git push origin ${shQuote(branchName)}`
    );
    if (commandResponse.exitCode !== 0) {
      console.error(`Failed to commit changes. Exit code: ${commandResponse.exitCode}`);
      console.error(`Output: ${commandResponse.output}`);
      throw new Error(`Failed to commit changes. Exit code: ${commandResponse.exitCode}`);
    }

    await this.createPullRequest(branchName, commitTitle, commitMessage, userMessage);
  }

  private async cloneRepository(): Promise<void> {
    const commandResponse = await this.sandbox.execute(
      `git clone ${this.repoUrl} ${this.targetDir}`
    );
    if (commandResponse.exitCode !== 0) {
      throw new Error(
        `Failed to clone repository. Exit code: ${commandResponse.exitCode}. Output: ${commandResponse.output}`
      );
    }
  }

  private async generateCommitInformation(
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
      model: this.model,
      responseFormat: toolStrategy(zodSchema),
      systemPrompt: `You are a headless coding agent. Your task is to generate a commit title and message based on the provided git diff. Please ensure that the commit title is concise and descriptive, and the commit message provides sufficient detail about the changes made.`,
    });

    const result = await agent.invoke({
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

    return result.structuredResponse;
  }

  private async createPullRequest(
    branchName: string,
    commitTitle: string,
    commitMessage: string,
    originalPrompt: string
  ): Promise<void> {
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
      `Base: \`${this.baseBranch}\``,
    ].join('\n');

    const prResponse = await this.octokit.rest.pulls.create({
      owner: this.repoOwner,
      repo: this.repoName,
      title: commitTitle,
      head: branchName,
      base: this.baseBranch,
      body: prBody,
    });

    console.log('Pull request created:', prResponse.data.html_url);
  }
}
