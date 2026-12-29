import { readFileSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { parse } from 'yaml';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

export interface Config {
  sandbox: {
    kit: string;
  };
}

let configCache: Config | null = null;

export function loadConfig(): Config {
  if (configCache) {
    return configCache;
  }

  const configPath = join(__dirname, '..', 'config.yaml');
  const fileContent = readFileSync(configPath, 'utf-8');
  const parsed = parse(fileContent) as Config;

  configCache = parsed;
  return parsed;
}

export function getSandboxKit(): string {
  return loadConfig().sandbox.kit;
}
