import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { RunTree } from 'langsmith/run_trees';
import { withRunTree } from 'langsmith/traceable';
import * as z from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { toolReasoningMiddleware } from './toolReasoningMiddleware.ts';

describe('toolReasoningMiddleware', () => {
  it('adds reasoning fields to Zod and JSON Schema tools without changing the originals', async () => {
    const originalSchema = z.object({ path: z.string() });
    const invoke = vi.fn();
    const func = vi.fn();
    const zodTool = {
      name: 'read_file',
      description: 'Read a file',
      schema: originalSchema,
      invoke,
      func,
    };
    const jsonSchemaTool = {
      name: 'mcp_tool',
      schema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    };
    let tools: unknown[] = [];
    const wrapModelCall = toolReasoningMiddleware.wrapModelCall;

    if (!wrapModelCall) {
      throw new Error('wrapModelCall hook is missing');
    }

    await wrapModelCall(
      { tools: [zodTool, jsonSchemaTool] } as unknown as Parameters<typeof wrapModelCall>[0],
      async (request) => {
        tools = request.tools;
        return new AIMessage('ok');
      }
    );

    const [augmentedZodTool, augmentedJsonSchemaTool] = tools as [
      typeof zodTool,
      typeof jsonSchemaTool & {
        schema: { required: string[]; properties: Record<string, unknown> };
      },
    ];

    expect(augmentedZodTool).not.toBe(zodTool);
    expect(augmentedZodTool.schema.safeParse({ path: 'README.md' }).success).toBe(false);
    expect(
      augmentedZodTool.schema.safeParse({
        path: 'README.md',
        innerThought: 'Need to inspect this file.',
        confidence: 'high',
      }).success
    ).toBe(true);
    expect(augmentedZodTool.invoke).toBe(invoke);
    expect(augmentedZodTool.func).toBe(func);
    expect(originalSchema.safeParse({ path: 'README.md' }).success).toBe(true);

    expect(augmentedJsonSchemaTool).not.toBe(jsonSchemaTool);
    expect(augmentedJsonSchemaTool.schema.required).toEqual(['path', 'innerThought', 'confidence']);
    expect(augmentedJsonSchemaTool.schema.properties['confidence']).toMatchObject({
      type: 'string',
      enum: ['low', 'medium', 'high'],
    });
    expect(jsonSchemaTool.schema.required).toEqual(['path']);
  });

  it('records reasoning on the active run and removes it before tool execution', async () => {
    const runTree = new RunTree({
      name: 'tool-reasoning-test',
      run_type: 'chain',
      inputs: {},
      metadata: { existing: true },
      tags: ['existing-tag'],
      tracingEnabled: false,
    });
    const wrapToolCall = toolReasoningMiddleware.wrapToolCall;
    let toolArgs: Record<string, unknown> | undefined;

    if (!wrapToolCall) {
      throw new Error('wrapToolCall hook is missing');
    }

    await withRunTree(runTree, async () => {
      await wrapToolCall(
        {
          toolCall: {
            id: 'call-1',
            name: 'read_file',
            args: {
              path: 'README.md',
              innerThought: 'I need the project overview.',
              confidence: 'medium',
            },
          },
          tool: undefined,
          state: {},
          runtime: {},
        } as unknown as Parameters<typeof wrapToolCall>[0],
        async (request) => {
          toolArgs = request.toolCall.args;
          return new ToolMessage({ content: 'file contents', tool_call_id: 'call-1' });
        }
      );
    });

    expect(toolArgs).toEqual({ path: 'README.md' });
    expect(runTree.metadata).toEqual({
      existing: true,
      innerThought: 'I need the project overview.',
      confidence: 'medium',
    });
    expect(runTree.tags).toEqual(['existing-tag', 'confidence:medium']);
  });
});
