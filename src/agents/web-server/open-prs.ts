import { listOpenPullRequests, type OpenPullRequest } from '../../github.ts';
import {
  createOpenItemsPoller,
  defaultItemLabel,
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

/** How often the list of open pull requests is refreshed from GitHub. */
export const OPEN_PRS_REFRESH_INTERVAL_MS = OPEN_ITEMS_REFRESH_INTERVAL_MS;

/** Repository whose open pull requests are listed in the PR dropdowns. */
export { REPOSITORY_NAME, REPOSITORY_OWNER };

export type { OpenPullRequest };

export interface OpenPrsPollerOptions extends Omit<
  OpenItemsPollerOptions<OpenPullRequest>,
  'fetchItems' | 'itemLabel'
> {
  /** Fetcher used to list open pull requests. Defaults to the GitHub REST API. */
  fetchOpenPrs?: (owner: string, repo: string) => Promise<OpenPullRequest[]>;
}

export type OpenPrsPoller = Omit<OpenItemsPoller<OpenPullRequest>, 'getItems'> & {
  /** The open pull requests. See {@link OpenItemsPoller.getItems}. */
  getPullRequests(): Promise<OpenPullRequest[]>;
};

/**
 * Keeps a cached list of the repository's open pull requests, refreshed from GitHub
 * every minute. Concurrent refreshes share one request, and a failed refresh keeps
 * the previously fetched list so a transient GitHub error never empties the dropdowns.
 */
export function createOpenPrsPoller(options: OpenPrsPollerOptions = {}): OpenPrsPoller {
  const { fetchOpenPrs, ...rest } = options;
  const poller = createOpenItemsPoller<OpenPullRequest>({
    ...rest,
    fetchItems: fetchOpenPrs ?? listOpenPullRequests,
    itemLabel: 'pull requests',
  });
  return { ...poller, getPullRequests: poller.getItems };
}

/** A dropdown in the UI that lets the user pick one of the open pull requests. */
export type PrDropdown = Dropdown;

/** The PR dropdowns rendered on the page, one per PR-related agent. */
export const PR_DROPDOWNS: PrDropdown[] = [
  { id: 'pr-agent-url', signal: 'prAgentUrl', placeholder: 'Select an open PR…' },
  { id: 'pr-merge-main-url', signal: 'prMergeMainUrl', placeholder: 'Select an open PR…' },
  {
    id: 'pr-fix-failed-actions-url',
    signal: 'prFixFailedActionsUrl',
    placeholder: 'Select an open PR…',
  },
  { id: 'pr-review-url', signal: 'prReviewUrl', placeholder: 'Select an open PR…' },
];

/** Looks up the PR dropdown definition for a signal name. Throws when unknown. */
export function getPrDropdown(signal: string): PrDropdown {
  return getDropdown(PR_DROPDOWNS, signal, 'PR');
}

/** Option label for a pull request: `#<number> — <title>` plus ` (draft)` for drafts. */
function describePullRequest(pr: OpenPullRequest): string {
  return `${defaultItemLabel(pr)}${pr.draft ? ' (draft)' : ''}`;
}

/**
 * Renders the `<option>` elements of a PR dropdown for the given open pull requests,
 * keeping the option matching `selectedUrl` selected.
 */
export function renderPrOptions(
  pullRequests: OpenPullRequest[],
  placeholder: string,
  selectedUrl = ''
): string {
  return renderOptions(pullRequests, placeholder, selectedUrl, describePullRequest);
}

/**
 * Renders a `<select>` that lets the user pick one of the open pull requests. The
 * element's id doubles as the target of the `datastar-patch-elements` event that
 * replaces its options whenever the list of open pull requests changes.
 */
export function renderPrSelect(dropdown: PrDropdown, pullRequests: OpenPullRequest[] = []): string {
  return renderSelect(dropdown, pullRequests, describePullRequest);
}

/**
 * Builds the Datastar events that replace every PR dropdown's options with the given
 * open pull requests, preserving the selection held in `signals`.
 */
export function renderPrOptionsEvents(
  pullRequests: OpenPullRequest[],
  signals: Record<string, unknown> = {},
  dropdowns: PrDropdown[] = PR_DROPDOWNS
): string {
  return renderOptionsEvents(pullRequests, signals, dropdowns, describePullRequest);
}

export { readDatastarSignals };
export type { OpenItem };
