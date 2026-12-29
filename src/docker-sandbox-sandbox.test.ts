import { spawn } from 'node:child_process';
import { mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DockerSandboxSandbox } from './docker-sandbox-sandbox.ts';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:fs', () => ({
  mkdtempSync: vi.fn(),
  unlinkSync: vi.fn(),
  writeFileSync: vi.fn(),
}));

describe('DockerSandboxSandbox.execute', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(mkdtempSync).mockReturnValue('temporary-directory');
  });

  it.each([
    { exitCode: 0, output: 'cloned\n' },
    { exitCode: 1, output: 'clone failed\n' },
  ])(
    'executes the copied script with a shell and returns exit code $exitCode',
    async ({ exitCode, output }) => {
      const calls: string[][] = [];
      const { spawn: realSpawn } =
        await vi.importActual<typeof import('node:child_process')>('node:child_process');
      vi.mocked(spawn).mockImplementation((_command, args) => {
        const commandArgs = args as string[];
        calls.push(commandArgs);
        const code =
          commandArgs[0] === 'exec'
            ? `process.stdout.write(${JSON.stringify(output)}); process.exitCode = ${exitCode}`
            : '';
        return realSpawn(process.execPath, ['-e', code]);
      });

      const sandbox = new DockerSandboxSandbox({ id: 'sandbox-id' });
      const command = "git clone 'https://example.com/repo.git' /tmp/code";
      const response = await sandbox.execute(command);

      const scriptPath = join('temporary-directory', 'command.sh');
      expect(writeFileSync).toHaveBeenCalledWith(scriptPath, command, { mode: 0o755 });
      expect(calls).toHaveLength(2);
      expect(calls[0]).toEqual([
        'cp',
        '--no-input',
        scriptPath,
        expect.stringMatching(/^sandbox-id:\/tmp\/sbx-command-.*\.sh$/),
      ]);
      const remotePath = calls[0]![3]!.slice('sandbox-id:'.length);
      expect(calls[1]).toEqual(['exec', '--no-input', 'sandbox-id', '/bin/sh', remotePath]);
      expect(response).toEqual({ exitCode, output, truncated: false });
      expect(unlinkSync).toHaveBeenCalledWith(scriptPath);
    }
  );
});

describe('DockerSandboxSandbox.create', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('passes --allow-url for each network URL when networkUrls is provided', async () => {
    const calls: string[][] = [];
    const { spawn: realSpawn } =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');
    vi.mocked(spawn).mockImplementation((_command, args) => {
      const commandArgs = args as string[];
      calls.push(commandArgs);
      return realSpawn(process.execPath, ['-e', 'process.exitCode = 0']);
    });

    await DockerSandboxSandbox.create({
      kit: 'sbx/kits/test:1.0',
      allowedNetworks: ['https://github.com', 'https://registry.npmjs.org'],
    });

    // 1 create call + 1 policy call per network
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual([
      'create',
      'sbx/shell',
      '--no-input',
      '--debug',
      '--name',
      expect.any(String),
      '--kit',
      'sbx/kits/test:1.0',
    ]);
    expect(calls[1]).toEqual([
      'policy',
      'allow',
      'network',
      '--sandbox',
      expect.any(String),
      'https://github.com',
    ]);
    expect(calls[2]).toEqual([
      'policy',
      'allow',
      'network',
      '--sandbox',
      expect.any(String),
      'https://registry.npmjs.org',
    ]);
  });

  it('does not pass --allow-url when networkUrls is not provided', async () => {
    const calls: string[][] = [];
    const { spawn: realSpawn } =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');
    vi.mocked(spawn).mockImplementation((_command, args) => {
      const commandArgs = args as string[];
      calls.push(commandArgs);
      return realSpawn(process.execPath, ['-e', 'process.exitCode = 0']);
    });

    await DockerSandboxSandbox.create({ kit: 'sbx/kits/test:1.0' });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      'create',
      'sbx/shell',
      '--no-input',
      '--debug',
      '--name',
      expect.any(String),
      '--kit',
      'sbx/kits/test:1.0',
    ]);
    expect(calls[0]).not.toContain('--allow-url');
  });

  it('does not pass --allow-url when called with no options', async () => {
    const calls: string[][] = [];
    const { spawn: realSpawn } =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');
    vi.mocked(spawn).mockImplementation((_command, args) => {
      const commandArgs = args as string[];
      calls.push(commandArgs);
      return realSpawn(process.execPath, ['-e', 'process.exitCode = 0']);
    });

    await DockerSandboxSandbox.create();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      'create',
      'sbx/shell',
      '--no-input',
      '--debug',
      '--name',
      expect.any(String),
    ]);
    expect(calls[0]).not.toContain('--allow-url');
  });
});
