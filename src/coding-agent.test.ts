import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BaseSandbox, ExecuteResponse } from 'deepagents';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { Octokit } from 'octokit';

import { CodingAgent, researchInstructions, type CodingAgentDependencies } from './coding-agent.ts';
import type { GitSandbox } from './git.ts';

// ---------------------------------------------------------------------------
// Mock external agent-creation functions so CodingAgent can be tested in isolation
// ---------------------------------------------------------------------------

vi.mock('deepagents', () => ({
  createDeepAgent: vi.fn(),
  BaseSandbox: class {},
}));

vi.mock('langchain', () => ({
  createAgent: vi.fn(),
  toolStrategy: vi.fn((schema: unknown) => ({ schema })),
}));

import { createDeepAgent } from 'deepagents';
import { createAgent } from 'langchain';

const mockCreateDeepAgent = createDeepAgent as Mock;
const mockCreateAgent = createAgent as Mock;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeExecuteResponse(output: string, exitCode = 0): ExecuteResponse {
  return { exitCode, output, truncated: false };
}

function makeSandbox(overrides: Record<string, unknown> = {}): BaseSandbox & GitSandbox {
  const sandbox = {
    execute: vi.fn(async (command: string): Promise<ExecuteResponse> =>
      makeExecuteResponse('')
    ),
    close: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as BaseSandbox & GitSandbox;
  return sandbox;
}

function makeModel(): BaseLanguageModel {
  return {} as unknown as BaseLanguageModel;
}

function makeOctokit() {
  return {
    rest: {
      pulls: {
        create: vi.fn(async () => ({ data: { html_url: 'https://github.com/o/r/pull/1' } })),
      },
    },
  } as unknown as Octokit;
}

function makeDependencies(overrides: Partial<CodingAgentDependencies> = {}): CodingAgentDependencies {
  return {
    model: makeModel(),
    sandbox: makeSandbox(),
    octokit: makeOctokit(),
    targetDir: '/home/agent/workspace/code',
    repoUrl: 'https://github.com/andrzejressel/ai-factory-ts.git',
    systemPrompt: researchInstructions,
    repoOwner: 'andrzejressel',
    repoName: 'ai-factory-ts',
    baseBranch: 'main',
    ...overrides,
  };
}

describe('CodingAgent', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  describe('run()', () => {
    it('clones repo, streams agent, commits, and creates PR', async () => {
      const sandbox = makeSandbox({
        execute: vi.fn(async (command: string): Promise<ExecuteResponse> => {
          if (command.includes('git clone')) {
            return makeExecuteResponse('', 0);
          }
          if (command.includes('git checkout -b')) {
            return makeExecuteResponse('', 0);
          }
          return makeExecuteResponse('', 0);
        }),
      });

      const octokit = makeOctokit();

      // Deep agent stream returns an async iterable of chunks
      const mockStream = (async function* () {
        yield { agent: { messages: [] } };
      })();
      mockCreateDeepAgent.mockReturnValue({
        stream: vi.fn(async () => mockStream),
      });

      // Commit-info agent returns structured response
      mockCreateAgent.mockReturnValue({
        invoke: vi.fn(async () => ({
          structuredResponse: {
            commitTitle: 'chore: update things',
            commitMessage: 'Detailed commit message.',
            branchName: 'agent/update-things',
          },
        })),
      });

      const dependencies = makeDependencies({ sandbox, octokit });
      const agent = new CodingAgent(dependencies);

      await agent.run('Add a new feature');

      // clone
      expect(sandbox.execute).toHaveBeenCalledWith(
        'git clone https://github.com/andrzejressel/ai-factory-ts.git /home/agent/workspace/code'
      );

      // deep agent created with injected model/sandbox/systemPrompt
      expect(mockCreateDeepAgent).toHaveBeenCalledWith({
        model: dependencies.model,
        memory: ['/home/agent/workspace/code/AGENTS.md'],
        backend: sandbox,
        systemPrompt: researchInstructions,
      });

      // commit info agent used the model
      expect(mockCreateAgent).toHaveBeenCalledWith({
        model: dependencies.model,
        responseFormat: { schema: expect.any(Object) },
        systemPrompt: expect.stringContaining('commit title and message'),
      });

      // commit & push executed
      expect(sandbox.execute).toHaveBeenCalledWith(
        `cd /home/agent/workspace/code && git checkout -b 'agent/update-things' && git add . && git commit -m 'chore: update things' -m 'Detailed commit message.' && git push origin 'agent/update-things'`
      );

      // PR created
      expect(octokit.rest.pulls.create).toHaveBeenCalledWith({
        owner: 'andrzejressel',
        repo: 'ai-factory-ts',
        title: 'chore: update things',
        head: 'agent/update-things',
        base: 'main',
        body: expect.stringContaining('## Original Prompt'),
      });
    });

    it('throws when clone fails', async () => {
      const sandbox = makeSandbox({
        execute: vi.fn(async () => makeExecuteResponse('fatal: repo not found', 128)),
      });

      const dependencies = makeDependencies({ sandbox });
      const agent = new CodingAgent(dependencies);

      await expect(agent.run('do something')).rejects.toThrow(/Failed to clone repository/);
    });

    it('throws when commit/push fails', async () => {
      const sandbox = makeSandbox({
        execute: vi.fn(async (command: string): Promise<ExecuteResponse> => {
          if (command.includes('git clone')) {
            return makeExecuteResponse('', 0);
          }
          if (command.includes('git add -A') || command.includes('git diff --cached')) {
            return makeExecuteResponse('', 0);
          }
          return makeExecuteResponse('error', 1);
        }),
      });

      mockCreateDeepAgent.mockReturnValue({
        stream: vi.fn(async () => (async function* () {})()),
      });
      mockCreateAgent.mockReturnValue({
        invoke: vi.fn(async () => ({
          structuredResponse: {
            commitTitle: 'title',
            commitMessage: 'msg',
            branchName: 'branch',
          },
        })),
      });

      const dependencies = makeDependencies({ sandbox });
      const agent = new CodingAgent(dependencies);

      await expect(agent.run('do something')).rejects.toThrow(/Failed to commit changes/);
    });
  });

  describe('generateCommitInformation()', () => {
    it('returns structured response from the commit agent', async () => {
      mockCreateAgent.mockReturnValue({
        invoke: vi.fn(async () => ({
          structuredResponse: {
            commitTitle: 'fix: resolve bug',
            commitMessage: 'Fixed the thing.',
            branchName: 'fix/resolve-bug',
          },
        })),
      });

      const dependencies = makeDependencies();
      const agent = new CodingAgent(dependencies);

      // @ts-ignore - accessing private method for testing
      const result = await agent.generateCommitInformation('diff --git a/x.ts ...');

      expect(result).toEqual({
        commitTitle: 'fix: resolve bug',
        commitMessage: 'Fixed the thing.',
        branchName: 'fix/resolve-bug',
      });
      expect(mockCreateAgent).toHaveBeenCalledWith({
        model: dependencies.model,
        responseFormat: { schema: expect.any(Object) },
        systemPrompt: expect.stringContaining('git diff'),
      });
    });

    it('throws when structured response is undefined', async () => {
      mockCreateAgent.mockReturnValue({
        invoke: vi.fn(async () => ({ structuredResponse: undefined, messages: [] })),
      });

      const dependencies = makeDependencies();
      const agent = new CodingAgent(dependencies);

      // @ts-ignore
      await expect(agent.generateCommitInformation('diff')).rejects.toThrow(
        /Failed to generate commit information/
      );
    });
  });

  describe('createPullRequest()', () => {
    it('calls octokit with PR details including original prompt', async () => {
      const octokit = makeOctokit();
      const dependencies = makeDependencies({ octokit });
      const agent = new CodingAgent(dependencies);

      // @ts-ignore
      await agent.createPullRequest('my-branch', 'Title', 'Message body', 'Original prompt here');

      expect(octokit.rest.pulls.create).toHaveBeenCalledWith({
        owner: 'andrzejressel',
        repo: 'ai-factory-ts',
        title: 'Title',
        head: 'my-branch',
        base: 'main',
        body: expect.stringContaining('> Original prompt here'),
      });
    });
  });
});
