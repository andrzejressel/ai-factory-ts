/**
 * LangChain implementation of the agent services interfaces.
 *
 * This file is the single place where LangChain-specific types
 * (`ChatOpenAI`, `createAgent`, `toolStrategy`, `createDeepAgent`) are
 * imported and used. All other files depend only on the interfaces in
 * `interfaces.ts`, keeping LangChain encapsulated.
 */

import { ChatOpenAI } from '@langchain/openai';
import { createAgent, toolStrategy } from 'langchain';
import { createDeepAgent, type AnyBackendProtocol } from 'deepagents';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { ExecuteResponse } from 'deepagents';

import type {
  AgentServices,
  DeepAgentFactory,
  LanguageModelConfig,
  LanguageModelFactory,
  StructuredAgentFactory,
  StructuredAgentResult,
} from './interfaces.ts';

/**
 * Default NVIDIA-based language model configuration.
 *
 * Centralizes the model name, base URL, and generation parameters so
 * every entry point uses the same model settings.
 */
const DEFAULT_MODEL_CONFIG: LanguageModelConfig = {
  model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  temperature: 1,
  topP: 0.95,
  maxCompletionTokens: 16384,
  baseURL: 'https://integrate.api.nvidia.com/v1',
};

/**
 * Resolves the API key from the environment, throwing if missing.
 */
function resolveApiKey(apiKey?: string): string {
  const key = apiKey ?? process.env['NVIDIA_API_KEY'];
  if (!key) {
    throw new Error('NVIDIA_API_KEY environment variable is not set');
  }
  return key;
}

/**
 * Language model factory backed by `ChatOpenAI` pointed at the NVIDIA API.
 */
export class LangChainModelFactory implements LanguageModelFactory {
  createChatModel(config: LanguageModelConfig): BaseLanguageModel {
    return new ChatOpenAI({
      model: config.model ?? DEFAULT_MODEL_CONFIG.model,
      temperature: config.temperature ?? DEFAULT_MODEL_CONFIG.temperature,
      topP: config.topP ?? DEFAULT_MODEL_CONFIG.topP,
      maxCompletionTokens: config.maxCompletionTokens ?? DEFAULT_MODEL_CONFIG.maxCompletionTokens,
      configuration: {
        apiKey: resolveApiKey(config.apiKey),
        baseURL: config.baseURL ?? DEFAULT_MODEL_CONFIG.baseURL,
      },
    });
  }

  /** Creates the default NVIDIA-backed model. */
  createDefaultModel(): BaseLanguageModel {
    return this.createChatModel(DEFAULT_MODEL_CONFIG);
  }
}

/**
 * Structured-output agent factory backed by `createAgent` + `toolStrategy`.
 *
 * The returned invoke function accepts a messages array and returns a
 * `StructuredAgentResult` whose `structuredResponse` holds the parsed
 * output conforming to the supplied Zod schema.
 */
export class LangChainStructuredAgentFactory implements StructuredAgentFactory {
  constructor(private readonly modelFactory: LanguageModelFactory) {}

  createStructuredAgent<T extends Record<string, unknown>>(
    schema: unknown,
    systemPrompt: string
  ): (args: {
    messages: { role: string; content: string }[];
  }) => Promise<StructuredAgentResult<T>> {
    const model = this.modelFactory.createChatModel(DEFAULT_MODEL_CONFIG);

    const agent = createAgent({
      model,
      responseFormat: toolStrategy(schema as never),
      systemPrompt,
    });

    return async (args): Promise<StructuredAgentResult<T>> => {
      const result = await agent.invoke(args);
      return result as unknown as StructuredAgentResult<T>;
    };
  }
}

/**
 * Deep (streaming) agent factory backed by `createDeepAgent`.
 *
 * The returned object exposes a `stream` method that yields `ExecuteResponse`
 * chunks when called with `streamMode: 'updates'`.
 */
export class LangChainDeepAgentFactory implements DeepAgentFactory {
  constructor(
    private readonly modelFactory: LanguageModelFactory,
    private readonly sandbox: {
      execute(command: string): Promise<ExecuteResponse> | ExecuteResponse;
      id: string;
    }
  ) {}

  createDeepAgent(
    systemPrompt: string,
    memory?: string[]
  ): {
    stream: (args: {
      messages: { role: string; content: string }[];
    }) => Promise<AsyncIterable<unknown>>;
  } {
    const model = this.modelFactory.createChatModel(DEFAULT_MODEL_CONFIG);

    const agent = createDeepAgent({
      model,
      memory: memory ?? [],
      backend: this.sandbox as unknown as AnyBackendProtocol,
      systemPrompt,
    });

    return {
      stream: async (args) => {
        // `agent.stream` returns an async iterable when streamMode is 'updates'.
        const stream = await agent.stream(args, { streamMode: 'updates' });
        return stream as unknown as AsyncIterable<unknown>;
      },
    };
  }
}

/**
 * Default `AgentServices` implementation wiring together the LangChain-backed
 * factories. Entry points should construct this once and pass it to workflows.
 */
export class LangChainAgentServices implements AgentServices {
  readonly modelFactory: LanguageModelFactory;
  readonly structuredAgentFactory: StructuredAgentFactory;
  readonly deepAgentFactory: DeepAgentFactory;

  constructor(
    sandbox: { execute(command: string): Promise<ExecuteResponse> | ExecuteResponse; id: string },
    modelFactory: LanguageModelFactory = new LangChainModelFactory()
  ) {
    this.modelFactory = modelFactory;
    this.structuredAgentFactory = new LangChainStructuredAgentFactory(modelFactory);
    this.deepAgentFactory = new LangChainDeepAgentFactory(modelFactory, sandbox);
  }
}
