import { ChatOpenAI, type ClientOptions, type ChatOpenAICallOptions } from '@langchain/openai';
import type { ModelProfile } from '@langchain/core/language_models/profile';
import { uuidv7 } from 'uuidv7';

/**
 * Creates a shared ChatOpenAI model instance used by all agents.
 *
 * Centralizing model creation here makes it easy to support multiple models
 * in the future (e.g. selecting a model by name, provider, or environment).
 *
 * All agents currently use COMMANDCODE-hosted models via OpenAI-compatible API.
 */

/**
 * Input token limit advertised to the agent runtime for the shared model.
 *
 * The model name is not part of `@langchain/openai`'s built-in model profiles,
 * so `model.profile` would otherwise be `{}`. Consumers such as deepagents'
 * summarization middleware read `profile.maxInputTokens` to derive their
 * trigger/keep thresholds (fraction-based) and would fall back to a fixed
 * 170k-token trigger, which is above the real limit.
 */
export const MAX_INPUT_TOKENS = 100_000;

/**
 * `ChatOpenAI` subclass that reports a model profile with an explicit
 * `maxInputTokens` limit, so every agent (deep agents, extractor agents and
 * their subagents) sees the same 100k input budget.
 */
class SharedChatOpenAI extends ChatOpenAI {
  get profile(): ModelProfile {
    return { ...super.profile, maxInputTokens: MAX_INPUT_TOKENS };
  }

  /**
   * `ChatOpenAI.withConfig()` builds a plain `ChatOpenAI`, which would drop the
   * `profile` override above. Tool binding (`bindTools`) goes through
   * `withConfig`, so rebuild the same subclass here to keep the limit visible
   * on bound models too.
   */
  override withConfig(config: Partial<ChatOpenAICallOptions>) {
    const model = new SharedChatOpenAI(this.fields);
    model.defaultOptions = { ...this.defaultOptions, ...config };
    return model;
  }
}

function getCommandCodeConfig(): ClientOptions {
  return {
    apiKey:
      process.env['COMMANDCODE_API_KEY'] ||
      (() => {
        throw new Error('COMMANDCODE_API_KEY environment variable is not set');
      })(),
    baseURL: 'https://api.commandcode.ai/provider/v1',
    defaultHeaders: {
      'x-cmd-zdr': '1',
      'CommandCode-Session-Id': uuidv7(),
    },
  };
}

export function createSharedModel(): ChatOpenAI {
  return new SharedChatOpenAI({
    model: 'deepseek/deepseek-v4.1-flash',
    temperature: 1,
    topP: 0.95,
    maxCompletionTokens: 16384,
    configuration: getCommandCodeConfig(),
  });
}
