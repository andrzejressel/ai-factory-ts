import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDeepAgent, type SubAgent } from 'deepagents';
import { createSharedModel } from '../../llm.ts';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import {
  codeResearcherInstructions,
  createCodeResearcherSubagent,
  researchInstructions,
} from './research.ts';

/**
 * The filesystem middleware only touches the backend when a tool is called, so
 * a plain object with the sandbox's shape is enough to inspect the wiring.
 */
function fakeSandbox(): DockerSandboxSandbox {
  return {
    id: 'test-sandbox',
    execute: async () => ({ exitCode: 0, output: '', truncated: false }),
    uploadFiles: async () => [],
    downloadFiles: async () => [],
  } as unknown as DockerSandboxSandbox;
}

interface MiddlewareLike {
  name: string;
  tools?: readonly { name?: string; description?: string }[];
}

function middlewareNames(middleware: readonly { name: string }[]): string[] {
  return middleware.map((entry) => entry.name);
}

/** The compiled agent keeps its middleware stack on `options.middleware`. */
function agentMiddleware(agent: ReturnType<typeof createDeepAgent>): readonly MiddlewareLike[] {
  return (agent.options.middleware ?? []) as readonly MiddlewareLike[];
}

function findMiddleware(
  agent: ReturnType<typeof createDeepAgent>,
  name: string
): MiddlewareLike | undefined {
  return agentMiddleware(agent).find((entry) => entry.name === name);
}

function toolNames(middleware: MiddlewareLike | undefined): string[] {
  return (middleware?.tools ?? []).map((tool) => tool.name ?? '');
}

function filesystemToolNames(spec: SubAgent): string[] {
  const fsMiddleware = spec.middleware?.find((entry) => entry.name === 'FilesystemMiddleware') as
    MiddlewareLike | undefined;
  return toolNames(fsMiddleware);
}

beforeEach(() => {
  process.env['COMMANDCODE_API_KEY'] = 'test-key';
});

afterEach(() => {
  delete process.env['COMMANDCODE_API_KEY'];
});

describe('code-researcher subagent', () => {
  it('is a read-only filesystem researcher sharing the parent sandbox', () => {
    const sandbox = fakeSandbox();

    const spec = createCodeResearcherSubagent(sandbox);

    expect(spec.name).toBe('code-researcher');
    expect(spec.mode ?? 'isolated').toBe('isolated');
    expect(spec.systemPrompt).toBe(codeResearcherInstructions);
    expect(spec.description).toContain('node_modules');

    const tools = filesystemToolNames(spec);
    expect(tools).toEqual(['ls', 'read_file', 'glob', 'grep']);
    // No mutating or shell tools: the subagent may only read.
    expect(tools).not.toContain('write_file');
    expect(tools).not.toContain('edit_file');
    expect(tools).not.toContain('delete');
    expect(tools).not.toContain('execute');
  });

  it('is exposed to the parent agent through the task tool', () => {
    const sandbox = fakeSandbox();

    const agent = createDeepAgent({
      model: createSharedModel(),
      backend: sandbox,
      systemPrompt: researchInstructions,
      subagents: [createCodeResearcherSubagent(sandbox)],
    });

    const names = middlewareNames(agentMiddleware(agent));
    expect(names).toContain('subAgentMiddleware');

    const taskTool = findMiddleware(agent, 'subAgentMiddleware')?.tools?.find(
      (tool) => tool.name === 'task'
    );

    expect(taskTool).toBeDefined();
    // The parent model picks a subagent by the listing in the task tool description.
    expect(taskTool?.description).toContain('code-researcher');
    // The default general-purpose subagent is still available.
    expect(taskTool?.description).toContain('general-purpose');
  });

  it('leaves the parent agent with the full filesystem tool set', () => {
    const sandbox = fakeSandbox();

    const agent = createDeepAgent({
      model: createSharedModel(),
      backend: sandbox,
      systemPrompt: researchInstructions,
      subagents: [createCodeResearcherSubagent(sandbox)],
    });

    const fsTools = toolNames(findMiddleware(agent, 'FilesystemMiddleware'));

    expect(fsTools).toEqual(
      expect.arrayContaining(['read_file', 'write_file', 'edit_file', 'execute'])
    );
  });

  it('steers the parent agent to delegate node_modules research', () => {
    expect(researchInstructions).toContain('code-researcher');
    expect(researchInstructions).toContain('node_modules');
    expect(researchInstructions).toContain('`task` tool');
  });

  it('warns that the commit is generated from the working-tree diff', () => {
    // The harness generates the commit message from `git diff --cached`; an
    // empty diff means the flow produces no commit/PR.
    expect(researchInstructions).toContain('git diff --cached');
    expect(researchInstructions).toContain('git add -A');
    expect(researchInstructions).toContain('empty');
    // Revert tasks: a plain `git revert` commits and leaves an empty diff.
    expect(researchInstructions).toContain('git revert --no-commit');
    expect(researchInstructions).toContain('git apply --reverse');
  });
});
