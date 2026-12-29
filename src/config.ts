import { parse } from 'yaml';
import { getFileFromRepo } from './github.ts';

export interface Config {
  sandbox: {
    kit: string;
    networkUrls?: string[];
  };
}

let configCache: Config | null = null;

export async function loadConfig(): Promise<Config> {
  if (configCache) {
    return configCache;
  }

  const fileContent = await getFileFromRepo({
    owner: 'andrzejressel',
    repo: 'ai-factory-ts',
    path: 'config.yaml',
  });

  const parsed = parse(fileContent) as Config;

  configCache = parsed;
  return parsed;
}

export async function getSandboxKit(): Promise<string> {
  return (await loadConfig()).sandbox.kit;
}

export async function getSandboxNetworkUrls(): Promise<string[]> {
  return (await loadConfig()).sandbox.networkUrls ?? [];
}
