import { describe, it, expect } from 'vitest';
import { appendOriginalPrompt } from './generate-commit-info.ts';

describe('appendOriginalPrompt', () => {
  it('appends the original prompt under an "## Original Prompt" section', () => {
    const result = appendOriginalPrompt('Add a feature', 'Do the thing');

    expect(result).toBe('Add a feature\n\n## Original Prompt\n\nDo the thing');
  });

  it('preserves multiline prompts verbatim', () => {
    const prompt = 'Line one\n\nLine two';
    const result = appendOriginalPrompt('Title', prompt);

    expect(result.endsWith(prompt)).toBe(true);
    expect(result).toContain('## Original Prompt');
  });
});
