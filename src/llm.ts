import { ChatOpenAI } from '@langchain/openai';

/**
 * Creates a shared ChatOpenAI model instance used by all agents.
 *
 * Centralizing model creation here makes it easy to support multiple models
 * in the future (e.g. selecting a model by name, provider, or environment).
 *
 * All agents currently use the same NVIDIA Nemotron model via OpenAI-compatible API.
 */
export function createSharedModel(): ChatOpenAI {
  return new ChatOpenAI({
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
}
