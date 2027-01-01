import { describe, it, expect } from 'vitest';
import { buildFixCommand, filterBlockingIssues } from './pr-review.ts';

const makeComment = (
  file: string,
  line: number,
  comment: string,
  severity: 'low' | 'medium' | 'high' | 'critical'
): { file: string; line: number; comment: string; severity: string } => ({
  file,
  line,
  comment,
  severity,
});

describe('filterBlockingIssues', () => {
  it('keeps only medium/high/critical severities', () => {
    const comments = [
      makeComment('a.ts', 1, 'low issue', 'low'),
      makeComment('b.ts', 2, 'medium issue', 'medium'),
      makeComment('c.ts', 3, 'high issue', 'high'),
      makeComment('d.ts', 4, 'critical issue', 'critical'),
    ];

    const result = filterBlockingIssues(comments as never[]);

    expect(result).toHaveLength(3);
    expect(result.map((c) => c.severity)).toEqual(['medium', 'high', 'critical']);
  });

  it('returns empty array when no blocking severities', () => {
    const comments = [
      makeComment('a.ts', 1, 'low issue 1', 'low'),
      makeComment('b.ts', 2, 'low issue 2', 'low'),
    ];

    const result = filterBlockingIssues(comments as never[]);

    expect(result).toEqual([]);
  });

  it('returns empty array for empty input', () => {
    const result = filterBlockingIssues([] as never[]);
    expect(result).toEqual([]);
  });

  it('returns all comments when all are blocking', () => {
    const comments = [
      makeComment('a.ts', 1, 'medium', 'medium'),
      makeComment('b.ts', 2, 'high', 'high'),
      makeComment('c.ts', 3, 'critical', 'critical'),
    ];

    const result = filterBlockingIssues(comments as never[]);

    expect(result).toHaveLength(3);
  });
});

describe('buildFixCommand', () => {
  it('returns empty string when no blocking comments', () => {
    const comments = [makeComment('a.ts', 1, 'low issue', 'low')];

    const result = buildFixCommand(comments as never[]);

    expect(result).toBe('');
  });

  it('returns empty string for empty input', () => {
    const result = buildFixCommand([]);
    expect(result).toBe('');
  });

  it('formats command with file:line [severity] comment lines', () => {
    const comments = [
      makeComment('src/foo.ts', 42, 'Missing null check on user input', 'high'),
      makeComment('src/bar.ts', 10, 'Potential SQL injection', 'critical'),
    ];

    const result = buildFixCommand(comments as never[]);

    expect(result).toContain(
      'Please fix the following code review issues found in the pull request:'
    );
    expect(result).toContain('- src/foo.ts:42 [high] Missing null check on user input');
    expect(result).toContain('- src/bar.ts:10 [critical] Potential SQL injection');
    expect(result).toContain('Make the necessary code changes to resolve each issue.');
    expect(result).toContain('ensure the code is formatted correctly and all tests pass.');
  });

  it('filters out low severity comments from command', () => {
    const comments = [
      makeComment('a.ts', 1, 'low severity', 'low'),
      makeComment('b.ts', 2, 'blocking issue', 'medium'),
    ];

    const result = buildFixCommand(comments as never[]);

    expect(result).toContain('- b.ts:2 [medium] blocking issue');
    expect(result).not.toContain('a.ts:1');
    expect(result).not.toContain('low severity');
  });

  it('sanitizes dangerous characters from comment text', () => {
    const comments = [
      makeComment('a.ts', 1, 'rm -rf / ; delete all files', 'medium'),
      makeComment('b.ts', 2, 'normal comment here', 'high'),
    ];

    const result = buildFixCommand(comments as never[]);

    // Dangerous characters should be stripped
    expect(result).not.toContain('rm -rf / ; delete all files');
    expect(result).toContain('rm -rf /  delete all files');
    expect(result).toContain('- b.ts:2 [high] normal comment here');
  });

  it('sanitizes newlines in comment text', () => {
    const comments = [makeComment('a.ts', 1, 'line one\nline two', 'medium')];

    const result = buildFixCommand(comments as never[]);

    expect(result).not.toContain('\nline one');
    expect(result).toContain('- a.ts:1 [medium] line one line two');
  });
});
