import {
  BaseSandbox,
  type ExecuteResponse,
  type FileDownloadResponse,
  type FileUploadResponse,
  type MaybePromise,
} from 'deepagents';

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { uuidv7 } from 'uuidv7';
import { DOWNLOAD_CHUNK_BYTES, shQuote, UPLOAD_CHUNK_CHARS } from './utils.ts';

export interface SandboxSecretOptions {
  /**
   * Service secret name, e.g. `github`, `anthropic`, `openai`.
   * Mutually exclusive with `registry`.
   */
  service?: string;
  /**
   * Container registry hostname to store pull credentials for (e.g. `ghcr.io`).
   * Mutually exclusive with `service`.
   */
  registry?: string;
  /** Registry username. Only valid together with `registry`; omit for token-only auth. */
  username?: string;
  /**
   * Secret value. It is piped through `sbx`'s standard input instead of being
   * passed as an argument so it never shows up in the host process list.
   */
  value: string;
}

export class DockerSandboxSandbox extends BaseSandbox {
  readonly id: string;
  #isRunning: boolean;

  constructor(options: { id: string }) {
    super();
    this.id = options.id;
    this.#isRunning = true;
  }

  static async create(options?: {
    kit?: string;
    allowedNetworks?: string[];
    /**
     * Secrets to store scoped to the newly created sandbox (applied right after
     * creation, before any command runs in it).
     */
    secrets?: SandboxSecretOptions[];
  }): Promise<DockerSandboxSandbox> {
    const id = uuidv7();
    const args = ['create', 'sbx/shell', '--no-input', '--debug', '--name', id];
    if (options?.kit) {
      args.push('--kit', options.kit);
    }

    const createProcess = spawn('sbx', args);
    const createChunks: Buffer[] = [];
    createProcess.stdout.on('data', (chunk) => createChunks.push(chunk));
    createProcess.stderr.on('data', (chunk) => createChunks.push(chunk));
    const [createCode] = await once(createProcess, 'exit');

    if (createCode !== 0) {
      const output = Buffer.concat(createChunks).toString();
      throw new Error(
        `Failed to create sandbox with id ${id}. Exit code: ${createCode}. Output: ${output}`
      );
    }

    const sandbox = new DockerSandboxSandbox({ id });

    try {
      // Add sandbox-scoped local network allow rules after creation.
      for (const network of options?.allowedNetworks ?? []) {
        const policyArgs = ['policy', 'allow', 'network', '--sandbox', id, network];
        const policyProcess = spawn('sbx', policyArgs);
        const policyChunks: Buffer[] = [];
        policyProcess.stdout.on('data', (chunk) => policyChunks.push(chunk));
        policyProcess.stderr.on('data', (chunk) => policyChunks.push(chunk));
        const [policyCode] = await once(policyProcess, 'exit');

        if (policyCode !== 0) {
          const output = Buffer.concat(policyChunks).toString();
          throw new Error(
            `Failed to allow network ${network} for sandbox ${id}. Exit code: ${policyCode}. Output: ${output}`
          );
        }
      }

      // Store sandbox-scoped secrets after creation.
      for (const secret of options?.secrets ?? []) {
        await sandbox.setSecret(secret);
      }

      return sandbox;
    } catch (error) {
      // Avoid leaving a sandbox behind if policy/secret configuration fails.
      await sandbox.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    if (!this.#isRunning) {
      throw new Error(`Sandbox with id ${this.id} is already closed.`);
    }
    const process = spawn('sbx', ['delete', this.id, '--no-input', '--debug', '--force']);
    const chunks: Buffer[] = [];
    process.stdout.on('data', (chunk) => chunks.push(chunk));
    process.stderr.on('data', (chunk) => chunks.push(chunk));
    const [code] = await once(process, 'exit');
    if (code !== 0) {
      const output = Buffer.concat(chunks).toString();
      throw new Error(
        `Failed to delete sandbox with id ${this.id}. Exit code: ${code}. Output: ${output}`
      );
    }
    this.#isRunning = false;
  }

  get isRunning(): boolean {
    return this.#isRunning;
  }

  /**
   * Stores a secret scoped to this sandbox only (`sbx secret set --sandbox <id>`).
   *
   * Service secrets (e.g. `github`, `anthropic`) are resolved by the sandbox proxy
   * on outbound requests — the value never enters the sandbox filesystem. Registry
   * credentials (`registry`) are used for registry logins inside this sandbox only.
   *
   * The secret value is written to `sbx`'s standard input (`--password-stdin` for
   * registry credentials) so it is not exposed as a command-line argument.
   *
   * @see https://docs.docker.com/reference/cli/sbx/secret/set/
   */
  async setSecret(options: SandboxSecretOptions): Promise<void> {
    if (!this.#isRunning) {
      throw new Error(`Sandbox with id ${this.id} is already closed.`);
    }
    if (!options.service && !options.registry) {
      throw new Error('Either service or registry must be provided to set a secret.');
    }
    if (options.service && options.registry) {
      throw new Error('Only one of service or registry may be provided to set a secret.');
    }
    if (options.username && !options.registry) {
      throw new Error('username can only be used together with registry.');
    }

    const args = ['secret', 'set'];
    if (options.service) {
      // `sbx secret set [SERVICE] [flags]` — the service name is positional.
      args.push(options.service);
    }
    args.push('--no-input', '--sandbox', this.id);
    if (options.registry) {
      args.push('--registry', options.registry, '--password-stdin');
      if (options.username) {
        args.push('--username', options.username);
      }
    }

    const process = spawn('sbx', args);
    const chunks: Buffer[] = [];
    process.stdout.on('data', (chunk) => chunks.push(chunk));
    process.stderr.on('data', (chunk) => chunks.push(chunk));

    // Feed the secret through stdin; the CLI reads the value from there.
    process.stdin.on('error', () => {
      // ignore EPIPE if the CLI exits before reading all of stdin
    });
    process.stdin.end(options.value);

    const [code] = await once(process, 'exit');
    if (code !== 0) {
      const output = Buffer.concat(chunks).toString();
      throw new Error(
        `Failed to set secret for sandbox with id ${this.id}. Exit code: ${code}. Output: ${output}`
      );
    }
  }

  private async runCommandInSandbox(args: string[]): Promise<ExecuteResponse> {
    return new Promise<ExecuteResponse>((resolve, reject) => {
      const process = spawn('sbx', args);
      const chunks: Buffer[] = [];

      process.stdout.on('data', (chunk) => {
        chunks.push(chunk);
      });

      process.stderr.on('data', (chunk) => {
        chunks.push(chunk);
      });

      process.on('close', (code) => {
        const output = Buffer.concat(chunks).toString();
        resolve({
          exitCode: code ?? 0,
          output,
          truncated: false,
        });
      });

      process.on('error', (err) => {
        console.error(`Failed to run sbx command in sandbox [${this.id}]:`, err);
        reject(err);
      });
    });
  }

  private async copyToSandbox(localPath: string, sandboxPath: string): Promise<void> {
    const res = await this.runCommandInSandbox([
      'cp',
      '--no-input',
      localPath,
      `${this.id}:${sandboxPath}`,
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`Failed to copy ${localPath} to sandbox [${this.id}]: ${res.output}`);
    }
  }

  async execute(command: string): Promise<ExecuteResponse> {
    // Write the command to a temporary script file instead of passing it via sh -c,
    // which avoids code injection through the command string.
    const uuid = uuidv7();
    const scriptDir = mkdtempSync(join(tmpdir(), 'sbx-exec-'));
    const scriptPath = join(scriptDir, 'command.sh');
    writeFileSync(scriptPath, command, { mode: 0o755 });

    const remotePath = `/tmp/sbx-command-${uuid}.sh`;
    try {
      await this.copyToSandbox(scriptPath, remotePath);

      return this.runCommandInSandbox(['exec', '--no-input', this.id, '/bin/sh', remotePath]);
    } finally {
      unlinkSync(scriptPath);
      try {
        unlinkSync(scriptDir);
      } catch {
        // ignore cleanup errors
      }
    }
  }

  async downloadFiles(paths: string[]): Promise<FileDownloadResponse[]> {
    try {
      const results: FileDownloadResponse[] = [];

      for (const path of paths) {
        if (!path || path.includes('\0')) {
          results.push({ path, content: null, error: 'invalid_path' });
          continue;
        }
        const p = shQuote(path);

        // Check existence/type and get size in one call.
        const stat = await this.execute(
          `if [ ! -e ${p} ]; then exit 44; ` +
            `elif [ -d ${p} ]; then exit 45; ` +
            `elif [ ! -r ${p} ]; then exit 46; ` +
            `else wc -c < ${p}; fi`
        );
        if (stat.exitCode !== 0) {
          results.push({
            path,
            content: null,
            error:
              stat.exitCode === 44
                ? 'file_not_found'
                : stat.exitCode === 45
                  ? 'is_directory'
                  : 'permission_denied',
          });
          continue;
        }

        const size = parseInt(stat.output.trim(), 10);
        const parts: Buffer[] = [];
        let failed = false;

        for (let offset = 0; offset < size; offset += DOWNLOAD_CHUNK_BYTES) {
          const res = await this.execute(
            `tail -c +${offset + 1} ${p} | head -c ${DOWNLOAD_CHUNK_BYTES} | base64 | tr -d '\\n'`
          );
          if (res.exitCode !== 0) {
            failed = true;
            break;
          }
          parts.push(Buffer.from(res.output.trim(), 'base64'));
        }

        const content = Buffer.concat(parts);
        if (failed || content.length !== size) {
          console.error(
            `download of ${path} failed: expected ${size} bytes, got ${content.length}`
          );
          results.push({ path, content: null, error: 'permission_denied' });
        } else {
          results.push({ path, content: new Uint8Array(content), error: null });
        }
      }
      return results;
    } catch (e) {
      console.error(`downloadFiles failed: ${e}`);
      throw e;
    }
  }

  async uploadFiles(files: Array<[string, Uint8Array]>): Promise<FileUploadResponse[]> {
    try {
      const results: FileUploadResponse[] = [];

      for (const [path, content] of files) {
        if (!path || path.includes('\0')) {
          results.push({ path, error: 'invalid_path' });
          continue;
        }
        const p = shQuote(path);

        const init = await this.execute(
          `if [ -d ${p} ]; then exit 45; fi; mkdir -p "$(dirname ${p})" && : > ${p}`
        );
        if (init.exitCode !== 0) {
          results.push({
            path,
            error: init.exitCode === 45 ? 'is_directory' : 'permission_denied',
          });
          continue;
        }

        const b64 = Buffer.from(content).toString('base64');
        let ok = true;

        for (let i = 0; i < b64.length; i += UPLOAD_CHUNK_CHARS) {
          const chunk = b64.slice(i, i + UPLOAD_CHUNK_CHARS);
          const res = await this.execute(`printf '%s' '${chunk}' | base64 -d >> ${p}`);
          if (res.exitCode !== 0) {
            console.error(`upload chunk failed for ${path}: ${res.output}`);
            ok = false;
            break;
          }
        }

        // Verify the size on disk matches what we sent.
        if (ok) {
          const check = await this.execute(`wc -c < ${p}`);
          if (parseInt(check.output.trim(), 10) !== content.length) {
            console.error(
              `size mismatch for ${path}: sent ${content.length}, got ${check.output.trim()}`
            );
            ok = false;
          }
        }

        results.push({ path, error: ok ? null : 'permission_denied' });
      }
      return results;
    } catch (e) {
      console.error(`uploadFiles failed: ${e}`);
      throw e;
    }
  }
}
