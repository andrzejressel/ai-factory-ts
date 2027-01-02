import { sandboxStandardTests } from '@langchain/sandbox-standard-tests/vitest';
import { DockerSandboxSandbox } from './docker-sandbox-sandbox';
import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

sandboxStandardTests({
  name: 'DockerSandbox',
  sequential: false,
  createSandbox: async (options) => {
    const sandbox = await DockerSandboxSandbox.create();
    for (const [key, value] of Object.entries(options?.initialFiles ?? {})) {
      await sandbox.write(key, value);
    }
    return sandbox;
  },
  closeSandbox: async (sandbox) => {
    await sandbox.close();
  },
  resolvePath: (name) => `/tmp/${name}`,
});

describe('network whitelist', () => {
  const sandboxes: DockerSandboxSandbox[] = [];

  afterEach(async () => {
    for (const sandbox of sandboxes) {
      if (sandbox.isRunning) {
        try {
          await sandbox.close();
        } catch {
          // ignore cleanup errors
        }
      }
    }
    sandboxes.length = 0;
  });

  it('should block curl without whitelist and allow after adding to whitelist', async () => {
    // Create sandbox without whitelist (no networkUrls)
    const sandbox = await DockerSandboxSandbox.create();
    sandboxes.push(sandbox);

    // Without whitelist, curl should fail
    const blocked = await sandbox.execute(
      'curl -s -L -o /dev/null -w "%{http_code}" --max-time 10 https://youtube.com'
    );
    expect(blocked.exitCode).toBe(0);
    expect(blocked.output.trim()).toBe('403');

    // Add website to whitelist
    const updatedSandbox = await DockerSandboxSandbox.create({
      kit: undefined,
      allowedNetworks: ['youtube.com:443', 'www.youtube.com:443'],
    });
    sandboxes.push(updatedSandbox);

    // With whitelist, curl should succeed
    const allowed = await updatedSandbox.execute(
      'curl -s -L -o /dev/null -w "%{http_code}" --max-time 10 https://youtube.com'
    );
    expect(allowed.exitCode).toBe(0);
    expect(allowed.output.trim()).toBe('200');
  }, 120_000);
});

describe('sandbox-scoped secrets', () => {
  const sandboxes: DockerSandboxSandbox[] = [];

  afterEach(async () => {
    for (const sandbox of sandboxes) {
      if (sandbox.isRunning) {
        try {
          await sandbox.close();
        } catch {
          // ignore cleanup errors
        }
      }
    }
    sandboxes.length = 0;
  });

  it('stores a service secret scoped to a single sandbox', async () => {
    const sandbox = await DockerSandboxSandbox.create();
    sandboxes.push(sandbox);

    // A fake token is fine: `sbx secret set --sandbox <id> <service>` stores the
    // value for this sandbox only, it does not validate the credential itself.
    await sandbox.setSecret({ service: 'github', value: 'ghp_integration_test_token' });

    const { spawn } = await import('node:child_process');
    const { once } = await import('node:events');

    const listProcess = spawn('sbx', ['secret', 'ls', '--sandbox', sandbox.id, '--json']);
    const chunks: Buffer[] = [];
    listProcess.stdout.on('data', (chunk) => chunks.push(chunk));
    listProcess.stderr.on('data', (chunk) => chunks.push(chunk));
    const [code] = await once(listProcess, 'exit');

    const output = Buffer.concat(chunks).toString();
    expect(code).toBe(0);
    expect(output).toContain('github');
    // The secret value itself must never be readable from the listing.
    expect(output).not.toContain('ghp_integration_test_token');
  }, 120_000);
});
