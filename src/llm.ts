import { ChatOpenAI } from '@langchain/openai';

/**
 * Creates a shared ChatOpenAI model instance used by all agents.
 *
 * Centralizing model creation here makes it easy to support multiple models
 * in the future (e.g. selecting a model by name, provider, or environment).
 *
 * All agents currently use NVIDIA-hosted models via OpenAI-compatible API.
 */

function getNvidiaConfig() {
  return {
    apiKey:
      process.env['NVIDIA_API_KEY'] ||
      (() => {
        throw new Error('NVIDIA_API_KEY environment variable is not set');
      })(),
    baseURL: 'https://integrate.api.nvidia.com/v1',
  };
}

export function createSharedModel(): ChatOpenAI {
  return new ChatOpenAI({
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    temperature: 1,
    topP: 0.95,
    maxCompletionTokens: 16384,
    configuration: getNvidiaConfig(),
  });
}

/**
 * Creates a ChatOpenAI model for Moonshot AI's Kimi K3.1 Pro model.
 * https://build.nvidia.com/moonshotai/kimi-k3_1-pro
 */
export function createKimiK31ProModel(): ChatOpenAI {
  return new ChatOpenAI({
    model: 'moonshotai/kimi-k3_1-pro',
    temperature: 1,
    topP: 0.95,
    maxCompletionTokens: 16384,
    configuration: getNvidiaConfig(),
  });
}

/**
 * Creates a ChatOpenAI model for Z.ai's GLM-5-3-Flash model.
 * https://build.nvidia.com/z-ai/glm-5-3-flash
 */
export function createGlm53FlashModel(): ChatOpenAI {
  return new ChatOpenAI({
    model: 'z-ai/glm-5-3-flash',
    temperature: 1,
    topP: 0.95,
    maxCompletionTokens: 16384,
    configuration: getNvidiaConfig(),
  });
}
