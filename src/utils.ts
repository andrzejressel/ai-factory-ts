import type { ExecuteResponse } from 'deepagents';

export const UPLOAD_CHUNK_CHARS = 1024; // base64 chars per command; multiple of 4, under Linux's 128KB per-arg limit
export const DOWNLOAD_CHUNK_BYTES = 1024; // raw bytes per read (multiple of 3)

export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Runs `npm run format` in the given sandbox directory to format code.
 * Throws if the format command fails.
 */
export async function formatCode(
  sandbox: { execute(command: string): Promise<{ exitCode: number | null; output: string }> },
  targetDir: string
): Promise<void> {
  console.log('Formatting code before commit...');
  const formatResponse = await sandbox.execute(`cd ${targetDir} && npm run format`);
  if (formatResponse.exitCode !== 0) {
    console.error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
    console.error(`Output: ${formatResponse.output}`);
    throw new Error(`Failed to format code. Exit code: ${formatResponse.exitCode}`);
  }
  console.log('Code formatted successfully.');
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
