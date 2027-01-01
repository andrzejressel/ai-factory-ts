import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { ModelProfile } from '@langchain/core/language_models/profile';
import { createSharedModel, MAX_INPUT_TOKENS } from './llm.ts';

/**
 * `bindTools`/`withConfig` are typed as returning a plain `Runnable`, which has
 * no `profile` in its type, even though the bound model keeps it at runtime.
 */
function profileOf(runnable: unknown): ModelProfile | undefined {
  return (runnable as { profile?: ModelProfile }).profile;
}

beforeEach(() => {
  process.env['COMMANDCODE_API_KEY'] = 'test-key';
});

afterEach(() => {
  delete process.env['COMMANDCODE_API_KEY'];
});

describe('createSharedModel', () => {
  it('exposes a 100_000 token input limit via the model profile', () => {
    expect(MAX_INPUT_TOKENS).toBe(100_000);

    const model = createSharedModel();

    expect(model.profile.maxInputTokens).toBe(100_000);
  });

  it('keeps the input limit after binding tools', () => {
    const model = createSharedModel();

    const boundModel = model.bindTools([]);

    expect(profileOf(boundModel)?.maxInputTokens).toBe(100_000);
  });

  it('keeps the input limit after withConfig', () => {
    const model = createSharedModel();

    const configuredModel = model.withConfig({});

    expect(profileOf(configuredModel)?.maxInputTokens).toBe(100_000);
  });

  it('throws when COMMANDCODE_API_KEY is missing', () => {
    delete process.env['COMMANDCODE_API_KEY'];

    expect(() => createSharedModel()).toThrow(/COMMANDCODE_API_KEY/);
  });
});
