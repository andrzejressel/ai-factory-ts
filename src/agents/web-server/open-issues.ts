import { listOpenIssues, type OpenIssue } from '../../github.ts';
import {
  createOpenItemsPoller,
  getDropdown,
  OPEN_ITEMS_REFRESH_INTERVAL_MS,
  readDatastarSignals,
  renderOptions,
  renderOptionsEvents,
  renderSelect,
  REPOSITORY_NAME,
  REPOSITORY_OWNER,
  type Dropdown,
  type OpenItem,
  type OpenItemsPoller,
  type OpenItemsPollerOptions,
} from './open-items.ts';

/** How often the list of open issues is refreshed from GitHub. */
export const OPEN_ISSUES_REFRESH_INTERVAL_MS = OPEN_ITEMS_REFRESH_INTERVAL_MS;

/** Repository whose open issues are listed in the issue dropdowns. */
export { REPOSITORY_NAME, REPOSITORY_OWNER };

export type { OpenIssue };

export interface OpenIssuesPollerOptions extends Omit<
  OpenItemsPollerOptions<OpenIssue>,
  'fetchItems' | 'itemLabel'
> {
  /** Fetcher used to list open issues. Defaults to the GitHub REST API. */
  fetchOpenIssues?: (owner: string, repo: string) => Promise<OpenIssue[]>;
}

export type OpenIssuesPoller = OpenItemsPoller<OpenIssue>;

/**
 * Keeps a cached list of the repository's open issues, refreshed from GitHub every
 * minute. Concurrent refreshes share one request, and a failed refresh keeps the
 * previously fetched list so a transient GitHub error never empties the dropdowns.
 */
export function createOpenIssuesPoller(options: OpenIssuesPollerOptions = {}): OpenIssuesPoller {
  const { fetchOpenIssues, ...rest } = options;
  return createOpenItemsPoller<OpenIssue>({
    ...rest,
    fetchItems: fetchOpenIssues ?? listOpenIssues,
    itemLabel: 'issues',
  });
}

/** A dropdown in the UI that lets the user pick one of the open issues. */
export type IssueDropdown = Dropdown;

/** The issue dropdowns rendered on the page, one per issue-related agent. */
export const ISSUE_DROPDOWNS: IssueDropdown[] = [
  { id: 'issue-refiner-url', signal: 'issueRefinerUrl', placeholder: 'Select an open issue…' },
];

/** Looks up the issue dropdown definition for a signal name. Throws when unknown. */
export function getIssueDropdown(signal: string): IssueDropdown {
  return getDropdown(ISSUE_DROPDOWNS, signal, 'issue');
}

/**
 * Renders the `<option>` elements of an issue dropdown for the given open issues,
 * keeping the option matching `selectedUrl` selected.
 */
export function renderIssueOptions(
  issues: OpenIssue[],
  placeholder: string,
  selectedUrl = ''
): string {
  return renderOptions(issues, placeholder, selectedUrl);
}

/**
 * Renders a `<select>` that lets the user pick one of the open issues. The element's id
 * doubles as the target of the `datastar-patch-elements` event that replaces its options
 * whenever the list of open issues changes.
 */
export function renderIssueSelect(dropdown: IssueDropdown, issues: OpenIssue[] = []): string {
  return renderSelect(dropdown, issues);
}

/**
 * Builds the Datastar events that replace every issue dropdown's options with the given
 * open issues, preserving the selection held in `signals`.
 */
export function renderIssueOptionsEvents(
  issues: OpenIssue[],
  signals: Record<string, unknown> = {},
  dropdowns: IssueDropdown[] = ISSUE_DROPDOWNS
): string {
  return renderOptionsEvents(issues, signals, dropdowns);
}

export { readDatastarSignals };
export type { OpenItem };
