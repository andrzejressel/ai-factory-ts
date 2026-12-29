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
      'curl -s -o /dev/null -w "%{http_code}" --max-time 10 https://example.com'
    );
    expect(blocked.exitCode).not.toBe(0);

    // Add website to whitelist
    const update = spawn('sbx', [
      'update',
      sandbox.id,
      '--allow-url',
      'https://example.com',
      '--no-input',
      '--debug',
    ]);
    const [updateCode] = await once(update, 'exit');
    if (updateCode !== 0) {
      throw new Error(`Failed to update sandbox whitelist. Exit code: ${updateCode}`);
    }

    // With whitelist, curl should succeed
    const allowed = await sandbox.execute(
      'curl -s -o /dev/null -w "%{http_code}" --max-time 10 https://example.com'
    );
    expect(allowed.exitCode).toBe(0);
    expect(allowed.output.trim()).toBe('200');
  });
});
