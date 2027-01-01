import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Octokit } from 'octokit';
import { getFileFromRepo, listOpenPullRequests } from './github.ts';

const mockGetContent = vi.fn();
const mockListPulls = vi.fn();

vi.mock('octokit', () => {
  const MockOctokit = vi.fn(function MockOctokit(this: any) {
    this.rest = {
      repos: {
        getContent: mockGetContent,
      },
      pulls: {
        list: mockListPulls,
      },
    };
  });
  return {
    Octokit: MockOctokit,
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env['GITHUB_TOKEN'] = 'test-token';
});

afterEach(() => {
  delete process.env['GITHUB_TOKEN'];
});

describe('getFileFromRepo', () => {
  it('fetches and decodes a file from main branch by default', async () => {
    const content = 'hello world\n';
    const base64Content = Buffer.from(content).toString('base64');
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', content: base64Content, encoding: 'base64' },
    } as any);

    const result = await getFileFromRepo({
      owner: 'andrzejressel',
      repo: 'ai-factory-ts',
      path: 'AGENTS.md',
    });

    expect(mockGetContent).toHaveBeenCalledWith({
      owner: 'andrzejressel',
      repo: 'ai-factory-ts',
      path: 'AGENTS.md',
      ref: 'main',
    });
    expect(result).toBe(content);
  });

  it('fetches a file from a specific branch', async () => {
    const content = 'feature branch content';
    const base64Content = Buffer.from(content).toString('base64');
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', content: base64Content, encoding: 'base64' },
    } as any);

    const result = await getFileFromRepo({
      owner: 'owner',
      repo: 'repo',
      path: 'src/index.ts',
      ref: 'feature-branch',
    });

    expect(mockGetContent).toHaveBeenCalledWith({
      owner: 'owner',
      repo: 'repo',
      path: 'src/index.ts',
      ref: 'feature-branch',
    });
    expect(result).toBe(content);
  });

  it('throws when the path is a directory', async () => {
    mockGetContent.mockResolvedValueOnce({
      data: [{ type: 'dir', name: 'src', path: 'src' }],
    } as any);

    await expect(getFileFromRepo({ owner: 'owner', repo: 'repo', path: 'src' })).rejects.toThrow(
      /is a directory, not a file/
    );
  });

  it('throws when GITHUB_TOKEN is not set', async () => {
    const originalToken = process.env['GITHUB_TOKEN'];
    delete process.env['GITHUB_TOKEN'];

    await expect(
      getFileFromRepo({ owner: 'owner', repo: 'repo', path: 'file.txt' })
    ).rejects.toThrow(/GITHUB_TOKEN environment variable is not set/);

    if (originalToken !== undefined) {
      process.env['GITHUB_TOKEN'] = originalToken;
    }
  });
});

describe('listOpenPullRequests', () => {
  it('lists the open pull requests of a repository', async () => {
    mockListPulls.mockResolvedValueOnce({
      data: [
        {
          number: 42,
          title: 'Add open PR dropdowns',
          html_url: 'https://github.com/owner/repo/pull/42',
          head: { ref: 'feature/dropdowns' },
          draft: false,
        },
        {
          number: 43,
          title: 'Work in progress',
          html_url: 'https://github.com/owner/repo/pull/43',
          head: { ref: 'feature/wip' },
          draft: true,
        },
      ],
    } as any);

    const result = await listOpenPullRequests('owner', 'repo');

    expect(mockListPulls).toHaveBeenCalledWith({
      owner: 'owner',
      repo: 'repo',
      state: 'open',
      per_page: 100,
    });
    expect(result).toEqual([
      {
        number: 42,
        title: 'Add open PR dropdowns',
        url: 'https://github.com/owner/repo/pull/42',
        headRef: 'feature/dropdowns',
        draft: false,
      },
      {
        number: 43,
        title: 'Work in progress',
        url: 'https://github.com/owner/repo/pull/43',
        headRef: 'feature/wip',
        draft: true,
      },
    ]);
  });

  it('returns an empty list when the repository has no open pull requests', async () => {
    mockListPulls.mockResolvedValueOnce({ data: [] } as any);

    await expect(listOpenPullRequests('owner', 'repo')).resolves.toEqual([]);
  });

  it('throws when GITHUB_TOKEN is not set', async () => {
    const originalToken = process.env['GITHUB_TOKEN'];
    delete process.env['GITHUB_TOKEN'];

    await expect(listOpenPullRequests('owner', 'repo')).rejects.toThrow(
      /GITHUB_TOKEN environment variable is not set/
    );

    if (originalToken !== undefined) {
      process.env['GITHUB_TOKEN'] = originalToken;
    }
  });
});
