/**
 * LangChain abstraction layer interfaces.
 *
 * These interfaces hide LangChain-specific types behind project-owned
 * abstractions so that callers (entry points, workflows, etc.) do not
 * import LangChain directly. This makes it possible to swap or mock
 * the underlying LangChain implementation without touching call sites.
 */

import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { ExecuteResponse } from 'deepagents';

/**
 * Configuration for creating a language model.
 */
export interface LanguageModelConfig {
  /** Model name (e.g. "nvidia/nemotron-3.5-super-vl-120b-a12b"). */
  model: string;
  /** Sampling temperature. */
  temperature?: number;
  /** Nucleus sampling probability. */
  topP?: number;
  /** Maximum number of completion tokens. */
  maxCompletionTokens?: number;
  /** API key used for authentication. */
  apiKey?: string;
  /** Base URL for the model provider. */
  baseURL?: string;
}

/**
 * Result of a structured agent invocation.
 *
 * @typeparam T - The shape of the structured response.
 */
export interface StructuredAgentResult<T> {
  /** The parsed structured response, if any. */
  structuredResponse?: T | null;
  /** Raw messages returned by the agent. */
  messages?: unknown[];
}

/**
 * Capabilities for creating agents that produce structured output.
 */
export interface StructuredAgentFactory {
  /**
   * Creates an agent that returns structured output conforming to the given Zod schema.
   *
   * @typeparam T - The TypeScript type inferred from the Zod schema.
   * @param schema - A Zod schema describing the expected output shape.
   * @param systemPrompt - System prompt steering the agent's behavior.
   * @returns An invoke-able agent function.
   */
  createStructuredAgent<T extends Record<string, unknown>>(
    schema: unknown,
    systemPrompt: string
  ): (args: { messages: { role: string; content: string }[] }) => Promise<StructuredAgentResult<T>>;
}

/**
 * Capabilities for creating streaming deep agents.
 */
export interface DeepAgentFactory {
  /**
   * Creates a deep agent that streams updates via the `updates` stream mode.
   *
   * @param systemPrompt - System prompt steering the agent's behavior.
   * @param memory - Optional list of memory file paths.
   * @returns An object with a `stream` method for consuming agent updates.
   */
  createDeepAgent(
    systemPrompt: string,
    memory?: string[]
  ): {
    stream: (args: {
      messages: { role: string; content: string }[];
    }) => Promise<AsyncIterable<unknown>>;
  };
}

/**
 * Factory for creating language models behind the abstraction.
 */
export interface LanguageModelFactory {
  /** Creates a chat language model from the given configuration. */
  createChatModel(config: LanguageModelConfig): BaseLanguageModel;
}

/**
 * High-level LangChain facade combining model + agent creation.
 *
 * Implementations may wrap LangChain, deepagents, or any other provider.
 */
export interface AgentServices {
  /** Factory for language models. */
  readonly modelFactory: LanguageModelFactory;
  /** Factory for structured-output agents. */
  readonly structuredAgentFactory: StructuredAgentFactory;
  /** Factory for deep (streaming) agents. */
  readonly deepAgentFactory: DeepAgentFactory;
}
