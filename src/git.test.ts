import { describe, it, expect, vi } from 'vitest';
import type { ExecuteResponse } from 'deepagents';
import { getGitDiff, getGitDiffOrEmpty, type GitSandbox } from './git.ts';

function makeSandbox(executeImpl: (command: string) => Promise<ExecuteResponse>): GitSandbox {
  return {
    execute: vi.fn(executeImpl),
  };
}

describe('getGitDiff', () => {
  it('stages all changes and returns the staged diff', async () => {
    const commands: string[] = [];
    const sandbox = makeSandbox(async (command) => {
      commands.push(command);
      if (command.includes('git add -A')) {
        return { exitCode: 0, output: '', truncated: false };
      }
      if (command.includes('git diff --cached')) {
        return {
          exitCode: 0,
          output:
            'diff --git a/foo.ts b/foo.ts\nnew file mode 100644\n--- /dev/null\n+++ b/foo.ts\n@@ -0,0 +1 @@\n+hello\n',
          truncated: false,
        };
      }
      return { exitCode: 0, output: '', truncated: false };
    });

    const result = await getGitDiff(sandbox, '/home/agent/workspace/code');

    expect(commands).toEqual([
      'cd /home/agent/workspace/code && git add -A',
      'cd /home/agent/workspace/code && git diff --cached',
    ]);
    expect(result).toContain('new file mode 100644');
    expect(result).toContain('+hello');
  });

  it('throws when git add -A fails', async () => {
    const sandbox = makeSandbox(async (command) => {
      if (command.includes('git add -A')) {
        return { exitCode: 1, output: 'fatal: not a git repository', truncated: false };
      }
      return { exitCode: 0, output: '', truncated: false };
    });

    await expect(getGitDiff(sandbox, '/home/agent/workspace/code')).rejects.toThrow(
      /Failed to stage changes with 'git add -A'/
    );
  });

  it('throws when git diff --cached fails', async () => {
    const sandbox = makeSandbox(async (command) => {
      if (command.includes('git add -A')) {
        return { exitCode: 0, output: '', truncated: false };
      }
      if (command.includes('git diff --cached')) {
        return { exitCode: 128, output: 'fatal: bad revision', truncated: false };
      }
      return { exitCode: 0, output: '', truncated: false };
    });

    await expect(getGitDiff(sandbox, '/home/agent/workspace/code')).rejects.toThrow(
      /Failed to get git diff/
    );
  });

  it('includes new untracked files because they are staged first', async () => {
    const sandbox = makeSandbox(async (command) => {
      if (command.includes('git add -A')) {
        return { exitCode: 0, output: '', truncated: false };
      }
      if (command.includes('git diff --cached')) {
        // Simulate that a brand-new file shows up in the staged diff
        return {
          exitCode: 0,
          output: 'diff --git a/new-file.txt b/new-file.txt\nnew file mode 100644\n',
          truncated: false,
        };
      }
      return { exitCode: 0, output: '', truncated: false };
    });

    const result = await getGitDiff(sandbox, '/home/agent/workspace/code');

    expect(result).toContain('new-file.txt');
    expect(result).toContain('new file mode');
  });
});

describe('getGitDiffOrEmpty', () => {
  it('returns an empty string instead of throwing when there are no changes', async () => {
    const sandbox = makeSandbox(async () => ({ exitCode: 0, output: '', truncated: false }));

    const result = await getGitDiffOrEmpty(sandbox, '/home/agent/workspace/code');

    expect(result).toBe('');
  });

  it('returns the staged diff when there are changes', async () => {
    const sandbox = makeSandbox(async (command) => {
      if (command.includes('git diff --cached')) {
        return {
          exitCode: 0,
          output: 'diff --git a/foo.ts b/foo.ts\n+changed\n',
          truncated: false,
        };
      }
      return { exitCode: 0, output: '', truncated: false };
    });

    const result = await getGitDiffOrEmpty(sandbox, '/home/agent/workspace/code');

    expect(result).toContain('+changed');
  });

  it('still throws when staging fails', async () => {
    const sandbox = makeSandbox(async (command) => {
      if (command.includes('git add -A')) {
        return { exitCode: 1, output: 'fatal: not a git repository', truncated: false };
      }
      return { exitCode: 0, output: '', truncated: false };
    });

    await expect(getGitDiffOrEmpty(sandbox, '/home/agent/workspace/code')).rejects.toThrow(
      /Failed to stage changes with 'git add -A'/
    );
  });
});
