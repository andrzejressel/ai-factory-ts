import { ChatOpenAI, type ClientOptions } from '@langchain/openai';
import { uuidv7 } from 'uuidv7';

/**
 * Creates a shared ChatOpenAI model instance used by all agents.
 *
 * Centralizing model creation here makes it easy to support multiple models
 * in the future (e.g. selecting a model by name, provider, or environment).
 *
 * All agents currently use COMMANDCODE-hosted models via OpenAI-compatible API.
 */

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
  return new ChatOpenAI({
    model: 'deepseek/deepseek-v4.1-flash',
    temperature: 1,
    topP: 0.95,
    maxCompletionTokens: 16384,
    configuration: getCommandCodeConfig(),
  });
}
