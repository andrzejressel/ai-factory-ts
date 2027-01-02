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

describe('DockerSandboxSandbox.setSecret', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  /**
   * Mocks `spawn` with a real node process so that stdin can be piped to the
   * fake `sbx` CLI, letting tests assert both the argv and the value read from
   * stdin (which the fake CLI echoes back to stderr when `echoStdin` is set).
   */
  async function mockSpawn(exitCode: number, output: string, options?: { echoStdin?: boolean }) {
    const calls: { args: string[]; stdin: string }[] = [];
    const { spawn: realSpawn } =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');

    vi.mocked(spawn).mockImplementation((_command, args) => {
      const commandArgs = args as string[];
      const record = { args: commandArgs, stdin: '' };
      calls.push(record);

      const finish = `process.stdout.write(${JSON.stringify(output)}); process.exitCode = ${exitCode};`;
      const script = options?.echoStdin
        ? `let data = ''; process.stdin.on('data', (chunk) => { data += chunk; }); process.stdin.on('end', () => { process.stderr.write(JSON.stringify(data)); ${finish} });`
        : finish;
      const child = realSpawn(process.execPath, ['-e', script]);
      child.stderr.on('data', (chunk) => {
        record.stdin += chunk.toString();
      });
      return child;
    });

    return calls;
  }

  it('stores a service secret scoped to the sandbox and passes the value via stdin', async () => {
    const calls = await mockSpawn(0, 'secret stored\n', { echoStdin: true });

    const sandbox = new DockerSandboxSandbox({ id: 'sandbox-id' });
    await sandbox.setSecret({ service: 'github', value: 'ghp_secret_value' });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual([
      'secret',
      'set',
      'github',
      '--no-input',
      '--sandbox',
      'sandbox-id',
    ]);
    // The secret value must never be passed as a command-line argument.
    expect(calls[0]!.args.join(' ')).not.toContain('ghp_secret_value');
    // ...but it must be piped through stdin.
    expect(JSON.parse(calls[0]!.stdin)).toBe('ghp_secret_value');
  });

  it('stores a registry credential scoped to the sandbox with --password-stdin', async () => {
    const calls = await mockSpawn(0, 'secret stored\n', { echoStdin: true });

    const sandbox = new DockerSandboxSandbox({ id: 'sandbox-id' });
    await sandbox.setSecret({
      registry: 'ghcr.io',
      username: 'some-user',
      value: 'registry-password',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual([
      'secret',
      'set',
      '--no-input',
      '--sandbox',
      'sandbox-id',
      '--registry',
      'ghcr.io',
      '--password-stdin',
      '--username',
      'some-user',
    ]);
    expect(calls[0]!.args.join(' ')).not.toContain('registry-password');
    expect(JSON.parse(calls[0]!.stdin)).toBe('registry-password');
  });

  it('throws when sbx exits with a non-zero code', async () => {
    await mockSpawn(1, 'secret rejected\n');

    const sandbox = new DockerSandboxSandbox({ id: 'sandbox-id' });

    await expect(sandbox.setSecret({ service: 'github', value: 'value' })).rejects.toThrow(
      /Failed to set secret for sandbox with id sandbox-id\. Exit code: 1\. Output: secret rejected/
    );
  });

  it('throws when neither service nor registry is provided', async () => {
    const sandbox = new DockerSandboxSandbox({ id: 'sandbox-id' });

    await expect(sandbox.setSecret({ value: 'value' })).rejects.toThrow(
      /Either service or registry must be provided/
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('throws when both service and registry are provided', async () => {
    const sandbox = new DockerSandboxSandbox({ id: 'sandbox-id' });

    await expect(
      sandbox.setSecret({ service: 'github', registry: 'ghcr.io', value: 'value' })
    ).rejects.toThrow(/Only one of service or registry may be provided/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('throws when username is provided without registry', async () => {
    const sandbox = new DockerSandboxSandbox({ id: 'sandbox-id' });

    await expect(
      sandbox.setSecret({ service: 'github', username: 'user', value: 'value' })
    ).rejects.toThrow(/username can only be used together with registry/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('throws when the sandbox is already closed', async () => {
    await mockSpawn(0, '');
    const sandbox = new DockerSandboxSandbox({ id: 'sandbox-id' });
    await sandbox.close();

    await expect(sandbox.setSecret({ service: 'github', value: 'value' })).rejects.toThrow(
      /already closed/
    );
  });
});

describe('DockerSandboxSandbox.create with secrets', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('stores each requested secret scoped to the created sandbox', async () => {
    const calls: string[][] = [];
    const { spawn: realSpawn } =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');
    vi.mocked(spawn).mockImplementation((_command, args) => {
      const commandArgs = args as string[];
      calls.push(commandArgs);
      const script = 'process.exitCode = 0';
      return realSpawn(process.execPath, ['-e', script]);
    });

    const sandbox = await DockerSandboxSandbox.create({
      kit: 'sbx/kits/test:1.0',
      secrets: [
        { service: 'github', value: 'ghp_token' },
        { registry: 'ghcr.io', username: 'user', value: 'registry-token' },
      ],
    });

    // create + 2 secret set calls
    expect(calls).toHaveLength(3);
    expect(calls[0]![0]).toBe('create');
    expect(calls[1]).toEqual(['secret', 'set', 'github', '--no-input', '--sandbox', sandbox.id]);
    expect(calls[2]).toEqual([
      'secret',
      'set',
      '--no-input',
      '--sandbox',
      sandbox.id,
      '--registry',
      'ghcr.io',
      '--password-stdin',
      '--username',
      'user',
    ]);
  });
});
