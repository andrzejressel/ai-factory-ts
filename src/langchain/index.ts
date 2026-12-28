/**
 * Public API for the LangChain abstraction layer.
 *
 * Consumers should import from this barrel rather than reaching into
 * LangChain directly. Implementation details live in `implementation.ts`.
 */

export type {
  AgentServices,
  DeepAgentFactory,
  LanguageModelConfig,
  LanguageModelFactory,
  StructuredAgentFactory,
  StructuredAgentResult,
} from './interfaces.ts';

export {
  LangChainAgentServices,
  LangChainDeepAgentFactory,
  LangChainModelFactory,
  LangChainStructuredAgentFactory,
} from './implementation.ts';

export type { CommitInformation } from './commit-information.ts';
export { generateCommitInformation } from './commit-information.ts';
