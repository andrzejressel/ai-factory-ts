import { describe, it, expect, vi, afterEach } from 'vitest';
import type { OpenPullRequest } from '../../github.ts';
import {
  createOpenPrsPoller,
  getPrDropdown,
  PR_DROPDOWNS,
  renderPrOptions,
  renderPrOptionsPatches,
  renderPrSelect,
} from './open-prs.ts';

const pr = (number: number, title = `PR ${number}`, overrides: Partial<OpenPullRequest> = {}) =>
  ({
    number,
    title,
    url: `https://github.com/andrzejressel/ai-factory-ts/pull/${number}`,
    headRef: `branch-${number}`,
    draft: false,
    ...overrides,
  }) satisfies OpenPullRequest;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('renderPrOptions', () => {
  it('renders only the placeholder when there are no open pull requests', () => {
    expect(renderPrOptions([], 'Select an open PR…')).toBe(
      '<option value="" selected>Select an open PR…</option>'
    );
  });

  it('renders one option per open pull request, using the PR URL as the value', () => {
    const html = renderPrOptions([pr(1, 'First'), pr(2, 'Second')], 'Select an open PR…');

    expect(html).toContain('<option value="" selected>Select an open PR…</option>');
    expect(html).toContain(
      '<option value="https://github.com/andrzejressel/ai-factory-ts/pull/1">#1 — First</option>'
    );
    expect(html).toContain(
      '<option value="https://github.com/andrzejressel/ai-factory-ts/pull/2">#2 — Second</option>'
    );
  });

  it('marks draft pull requests', () => {
    const html = renderPrOptions([pr(7, 'WIP', { draft: true })], 'Select an open PR…');

    expect(html).toContain('#7 — WIP (draft)');
  });

  it('keeps the currently selected pull request selected', () => {
    const prs = [pr(1), pr(2)];
    const html = renderPrOptions(prs, 'Select an open PR…', prs[1].url);

    expect(html).not.toContain('<option value="" selected>');
    expect(html).toContain(`<option value="${prs[1].url}" selected>#2 — PR 2</option>`);
  });

  it('falls back to the placeholder when the selected URL is no longer open', () => {
    const html = renderPrOptions([pr(1)], 'Select an open PR…', pr(99).url);

    expect(html).toContain('<option value="" selected>Select an open PR…</option>');
  });

  it('escapes HTML in titles and placeholders', () => {
    const html = renderPrOptions([pr(3, '<script>alert("x")</script>')], 'Pick <one>', pr(3).url);

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).toContain('Pick &lt;one&gt;');
  });

  it('keeps the fragment on a single line', () => {
    const html = renderPrOptions([pr(1, 'Title\nwith a newline')], 'Pick\none');

    expect(html).not.toContain('\n');
  });
});

describe('renderPrSelect', () => {
  it('renders a bound select whose id is the patch target', () => {
    const dropdown = getPrDropdown('prAgentUrl');
    const html = renderPrSelect(dropdown, [pr(1)]);

    expect(html.startsWith(`<select id="${dropdown.id}"`)).toBe(true);
    expect(html).toContain('data-signals:pr-agent-url');
    expect(html).toContain('data-bind:pr-agent-url');
    expect(html).toContain('>#1 — PR 1</option>');
  });

  it('renders the placeholder when no pull requests are available', () => {
    expect(renderPrSelect(getPrDropdown('prAgentUrl'), [])).toContain('Select an open PR…');
  });

  it('covers every PR-related agent', () => {
    expect(PR_DROPDOWNS.map((d) => d.signal)).toEqual([
      'prAgentUrl',
      'prMergeMainUrl',
      'prFixFailedActionsUrl',
      'prReviewUrl',
    ]);
  });

  it('throws for an unknown dropdown signal', () => {
    expect(() => getPrDropdown('nope')).toThrow(/No PR dropdown defined/);
  });
});

describe('renderPrOptionsPatches', () => {
  it('builds one patch per dropdown targeting its select', () => {
    const patches = renderPrOptionsPatches([pr(1)], { prReviewUrl: pr(1).url });

    expect(patches).toHaveLength(PR_DROPDOWNS.length);
    expect(patches.map((patch) => patch.selector)).toEqual(
      PR_DROPDOWNS.map((dropdown) => `#${dropdown.id}`)
    );
    for (const patch of patches) {
      expect(patch.elements).toContain(`<option value="${pr(1).url}"`);
      expect(patch.elements).toContain('>#1 — PR 1</option>');
    }
  });

  it('uses each dropdown signal to preserve its own selection', () => {
    const patches = renderPrOptionsPatches([pr(1), pr(2)], {
      prAgentUrl: pr(1).url,
      prReviewUrl: pr(2).url,
    });

    const prAgentPatch = patches.find((patch) => patch.selector === `#${PR_DROPDOWNS[0].id}`)!;
    const reviewPatch = patches.find((patch) => patch.selector === `#${PR_DROPDOWNS[3].id}`)!;

    expect(prAgentPatch.elements).toContain(`<option value="${pr(1).url}" selected>`);
    expect(reviewPatch.elements).toContain(`<option value="${pr(2).url}" selected>`);
  });

  it('keeps every patch fragment on a single line', () => {
    const patches = renderPrOptionsPatches([pr(1, 'Title\nwith a newline')], {
      prAgentUrl: pr(1).url,
    });

    for (const patch of patches) {
      expect(patch.elements).not.toContain('\n');
    }
  });
});

describe('createOpenPrsPoller', () => {
  it('caches the list and refreshes it every minute', async () => {
    vi.useFakeTimers();
    const fetchOpenPrs = vi.fn().mockResolvedValue([pr(1)]);

    const poller = createOpenPrsPoller({ fetchOpenPrs, intervalMs: 60_000 });
    poller.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchOpenPrs).toHaveBeenCalledTimes(1);
    expect(await poller.getPullRequests()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchOpenPrs).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it('shares a single request between concurrent callers', async () => {
    let resolveFetch: (prs: OpenPullRequest[]) => void = () => {};
    const fetchOpenPrs = vi.fn(
      () =>
        new Promise<OpenPullRequest[]>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const poller = createOpenPrsPoller({ fetchOpenPrs });
    const first = poller.refresh();
    const second = poller.refresh();
    resolveFetch([pr(1)]);
    await Promise.all([first, second]);

    expect(fetchOpenPrs).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous list when a refresh fails', async () => {
    const fetchOpenPrs = vi
      .fn()
      .mockResolvedValueOnce([pr(1)])
      .mockRejectedValueOnce(new Error('GitHub is down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const poller = createOpenPrsPoller({ fetchOpenPrs });
    await poller.refresh();
    expect(poller.getLastError()).toBeNull();

    await poller.refresh();
    expect(poller.getLastError()).toBe('GitHub is down');
    expect(await poller.getPullRequests()).toEqual([pr(1)]);
    expect(poller.getLastUpdated()).toBeInstanceOf(Date);
  });

  it('fetches on first use when the poller was never started', async () => {
    const fetchOpenPrs = vi.fn().mockResolvedValue([pr(1)]);
    const poller = createOpenPrsPoller({ fetchOpenPrs });

    expect(await poller.getPullRequests()).toEqual([pr(1)]);
    expect(fetchOpenPrs).toHaveBeenCalledTimes(1);
  });

  it('refetches on read once the cached list is older than the interval', async () => {
    let clock = 1_000;
    const fetchOpenPrs = vi
      .fn()
      .mockResolvedValueOnce([pr(1)])
      .mockResolvedValueOnce([pr(1), pr(2)]);
    const poller = createOpenPrsPoller({ fetchOpenPrs, intervalMs: 60_000, now: () => clock });

    expect(await poller.getPullRequests()).toHaveLength(1);

    clock += 30_000;
    expect(await poller.getPullRequests()).toHaveLength(1);
    expect(fetchOpenPrs).toHaveBeenCalledTimes(1);

    clock += 30_000;
    expect(await poller.getPullRequests()).toHaveLength(2);
    expect(fetchOpenPrs).toHaveBeenCalledTimes(2);
  });

  it('stops refreshing after stop()', async () => {
    vi.useFakeTimers();
    const fetchOpenPrs = vi.fn().mockResolvedValue([]);

    const poller = createOpenPrsPoller({ fetchOpenPrs, intervalMs: 60_000 });
    poller.start();
    poller.stop();
    await vi.advanceTimersByTimeAsync(180_000);

    expect(fetchOpenPrs).toHaveBeenCalledTimes(1);
  });
});
