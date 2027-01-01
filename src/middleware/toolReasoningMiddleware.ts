import { createMiddleware } from 'langchain';
import { getCurrentRunTree } from 'langsmith/traceable';
import * as z from 'zod';

export const AgentThinkingSchema = z.object({
  innerThought: z
    .string()
    .describe('Step-by-step reasoning for why you are calling this tool and what you expect.'),
  confidence: z
    .enum(['low', 'medium', 'high'])
    .describe('Confidence level (low, medium, high) in this tool choice.'),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function augmentJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = isRecord(schema['properties']) ? schema['properties'] : {};
  const required = Array.isArray(schema['required']) ? schema['required'] : [];

  return {
    ...schema,
    properties: {
      ...properties,
      innerThought: {
        type: 'string',
        description:
          'Step-by-step reasoning for why you are calling this tool and what you expect.',
      },
      confidence: {
        type: 'string',
        enum: ['low', 'medium', 'high'],
        description: 'Confidence level (low, medium, high) in this tool choice.',
      },
    },
    required: [...new Set([...required, 'innerThought', 'confidence'])],
  };
}

function augmentTool(tool: unknown): unknown {
  if (!isRecord(tool)) {
    return tool;
  }

  const schema = tool['schema'];
  if (schema instanceof z.ZodObject) {
    const clonedTool = Object.assign(Object.create(Object.getPrototypeOf(tool)), tool);
    clonedTool.schema = schema.extend(AgentThinkingSchema.shape);
    return clonedTool;
  }

  const clonedTool = { ...tool };
  let schemaAugmented = false;

  for (const key of ['schema', 'inputSchema', 'parameters']) {
    const value = tool[key];
    if (isRecord(value) && value['type'] === 'object' && isRecord(value['properties'])) {
      clonedTool[key] = augmentJsonSchema(value);
      schemaAugmented = true;
    }
  }

  const functionDefinition = tool['function'];
  if (isRecord(functionDefinition)) {
    const parameters = functionDefinition['parameters'];
    if (isRecord(parameters) && parameters['type'] === 'object') {
      clonedTool['function'] = {
        ...functionDefinition,
        parameters: augmentJsonSchema(parameters),
      };
      schemaAugmented = true;
    }
  }

  if (tool['type'] === 'object' && isRecord(tool['properties'])) {
    return augmentJsonSchema(tool);
  }

  return schemaAugmented ? clonedTool : tool;
}

export const toolReasoningMiddleware = createMiddleware({
  name: 'ToolReasoningMiddleware',
  wrapModelCall: async (request, handler) =>
    handler({
      ...request,
      tools: request.tools.map(augmentTool) as typeof request.tools,
    }),
  wrapToolCall: async (request, handler) => {
    const { innerThought, confidence, ...cleanArgs } = request.toolCall.args ?? {};
    const runTree = getCurrentRunTree(true);

    if (runTree && (innerThought !== undefined || confidence !== undefined)) {
      runTree.metadata = {
        ...runTree.metadata,
        ...(innerThought !== undefined ? { innerThought } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
      };

      if (confidence !== undefined) {
        runTree.tags = [...(runTree.tags ?? []), `confidence:${confidence}`];
      }
    }

    return handler({
      ...request,
      toolCall: {
        ...request.toolCall,
        args: cleanArgs,
      },
    });
  },
});
