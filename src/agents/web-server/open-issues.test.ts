import { describe, it, expect, vi, afterEach } from 'vitest';
import type { OpenIssue } from '../../github.ts';
import {
  createOpenIssuesPoller,
  getIssueDropdown,
  ISSUE_DROPDOWNS,
  renderIssueOptions,
  renderIssueOptionsEvents,
  renderIssueSelect,
} from './open-issues.ts';

const issue = (number: number, title = `Issue ${number}`, overrides: Partial<OpenIssue> = {}) =>
  ({
    number,
    title,
    url: `https://github.com/andrzejressel/ai-factory-ts/issues/${number}`,
    ...overrides,
  }) satisfies OpenIssue;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('renderIssueOptions', () => {
  it('renders only the placeholder when there are no open issues', () => {
    expect(renderIssueOptions([], 'Select an open issue…')).toBe(
      '<option value="" selected>Select an open issue…</option>'
    );
  });

  it('renders one option per open issue, using the issue URL as the value', () => {
    const html = renderIssueOptions(
      [issue(1, 'First'), issue(2, 'Second')],
      'Select an open issue…'
    );

    expect(html).toContain('<option value="" selected>Select an open issue…</option>');
    expect(html).toContain(
      '<option value="https://github.com/andrzejressel/ai-factory-ts/issues/1">#1 — First</option>'
    );
    expect(html).toContain(
      '<option value="https://github.com/andrzejressel/ai-factory-ts/issues/2">#2 — Second</option>'
    );
  });

  it('keeps the currently selected issue selected', () => {
    const issues = [issue(1), issue(2)];
    const html = renderIssueOptions(issues, 'Select an open issue…', issues[1].url);

    expect(html).not.toContain('<option value="" selected>');
    expect(html).toContain(`<option value="${issues[1].url}" selected>#2 — Issue 2</option>`);
  });

  it('falls back to the placeholder when the selected URL is no longer open', () => {
    const html = renderIssueOptions([issue(1)], 'Select an open issue…', issue(99).url);

    expect(html).toContain('<option value="" selected>Select an open issue…</option>');
  });

  it('escapes HTML in titles and placeholders', () => {
    const html = renderIssueOptions(
      [issue(3, '<script>alert("x")</script>')],
      'Pick <one>',
      issue(3).url
    );

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).toContain('Pick &lt;one&gt;');
  });
});

describe('renderIssueSelect', () => {
  it('renders a bound select whose id is the patch target', () => {
    const dropdown = getIssueDropdown('issueRefinerUrl');
    const html = renderIssueSelect(dropdown, [issue(1)]);

    expect(html.startsWith('<select id="issue-refiner-url"')).toBe(true);
    expect(html).toContain('data-signals:issue-refiner-url');
    expect(html).toContain('data-bind:issue-refiner-url');
    expect(html).toContain('>#1 — Issue 1</option>');
  });

  it('renders the placeholder when no issues are available', () => {
    expect(renderIssueSelect(getIssueDropdown('issueRefinerUrl'), [])).toContain(
      'Select an open issue…'
    );
  });

  it('covers every issue-related agent', () => {
    expect(ISSUE_DROPDOWNS.map((d) => d.signal)).toEqual(['issueRefinerUrl']);
  });

  it('throws for an unknown dropdown signal', () => {
    expect(() => getIssueDropdown('nope')).toThrow(/No issue dropdown defined/);
  });
});

describe('renderIssueOptionsEvents', () => {
  it('emits one patch event per dropdown targeting its select', () => {
    const events = renderIssueOptionsEvents([issue(1)], { issueRefinerUrl: issue(1).url });

    expect(events.match(/event: datastar-patch-elements/g)).toHaveLength(ISSUE_DROPDOWNS.length);
    for (const dropdown of ISSUE_DROPDOWNS) {
      expect(events).toContain(`data: selector #${dropdown.id}`);
    }
    expect(events).toContain('data: mode inner');
    expect(events).toContain(`<option value="${issue(1).url}" selected>#1 — Issue 1</option>`);
  });

  it('uses the dropdown signal to preserve its selection', () => {
    const events = renderIssueOptionsEvents([issue(1), issue(2)], {
      issueRefinerUrl: issue(2).url,
    });

    expect(events).toContain(`<option value="${issue(2).url}" selected>#2 — Issue 2</option>`);
  });
});

describe('createOpenIssuesPoller', () => {
  it('caches the list and refreshes it every minute', async () => {
    vi.useFakeTimers();
    const fetchOpenIssues = vi.fn().mockResolvedValue([issue(1)]);

    const poller = createOpenIssuesPoller({ fetchOpenIssues, intervalMs: 60_000 });
    poller.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchOpenIssues).toHaveBeenCalledTimes(1);
    expect(await poller.getItems()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchOpenIssues).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it('keeps the previous list when a refresh fails', async () => {
    const fetchOpenIssues = vi
      .fn()
      .mockResolvedValueOnce([issue(1)])
      .mockRejectedValueOnce(new Error('GitHub is down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const poller = createOpenIssuesPoller({ fetchOpenIssues });
    await poller.refresh();
    expect(poller.getLastError()).toBeNull();

    await poller.refresh();
    expect(poller.getLastError()).toBe('GitHub is down');
    expect(await poller.getItems()).toEqual([issue(1)]);
    expect(poller.getLastUpdated()).toBeInstanceOf(Date);
  });
});
