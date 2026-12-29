import type { ExecuteResponse } from 'deepagents';

export const UPLOAD_CHUNK_CHARS = 1024; // base64 chars per command; multiple of 4, under Linux's 128KB per-arg limit
export const DOWNLOAD_CHUNK_BYTES = 1024; // raw bytes per read (multiple of 3)

export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Installs dependencies in the sandbox using `npm ci`.
 * Throws if the command fails.
 */
export async function installDependencies(
  sandbox: { execute(command: string): Promise<ExecuteResponse> | ExecuteResponse },
  targetDir: string
): Promise<void> {
  console.log(`Installing dependencies with npm ci in ${targetDir}...`);
  const npmCiResponse = await sandbox.execute(`cd ${targetDir} && npm ci`);
  const result = await npmCiResponse;
  if (result.exitCode !== 0) {
    console.error(`npm ci failed. Exit code: ${result.exitCode}`);
    console.error(`Output: ${result.output}`);
    throw new Error(`npm ci failed. Exit code: ${result.exitCode}`);
  }
  console.log('npm ci completed successfully.');
}
