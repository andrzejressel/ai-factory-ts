import { listOpenPullRequests, type OpenPullRequest } from '../../github.ts';
import { escapeHtml, patchElementsEvent } from './html.ts';

/** How often the list of open pull requests is refreshed from GitHub. */
export const OPEN_PRS_REFRESH_INTERVAL_MS = 60_000;

/** Repository whose open pull requests are listed in the PR dropdowns. */
export const REPOSITORY_OWNER = 'andrzejressel';
export const REPOSITORY_NAME = 'ai-factory-ts';

export interface OpenPrsPollerOptions {
  /** Repository owner (user or org). Defaults to `REPOSITORY_OWNER`. */
  owner?: string;
  /** Repository name. Defaults to `REPOSITORY_NAME`. */
  repo?: string;
  /** Refresh interval in milliseconds. Defaults to one minute. */
  intervalMs?: number;
  /** Fetcher used to list open pull requests. Defaults to the GitHub REST API. */
  fetchOpenPrs?: (owner: string, repo: string) => Promise<OpenPullRequest[]>;
  /** Clock used to decide whether the cached list is still fresh. Defaults to `Date.now`. */
  now?: () => number;
}

export interface OpenPrsPoller {
  /** Fetches the open pull requests once and updates the cached list. Never throws. */
  refresh(): Promise<void>;
  /** Refreshes immediately and then every `intervalMs`. */
  start(): void;
  /** Stops the periodic refresh. */
  stop(): void;
  /**
   * The open pull requests. Waits for an in-flight refresh, and triggers one when the
   * cached list is missing or older than `intervalMs`, so the first page load is never
   * empty. Never throws.
   */
  getPullRequests(): Promise<OpenPullRequest[]>;
  /** Error message of the last failed refresh, or `null` if the last refresh succeeded. */
  getLastError(): string | null;
  /** When the list was last successfully refreshed, or `null` if it never was. */
  getLastUpdated(): Date | null;
}

/**
 * Keeps a cached list of the repository's open pull requests, refreshed from GitHub
 * every minute. Concurrent refreshes share one request, and a failed refresh keeps
 * the previously fetched list so a transient GitHub error never empties the dropdowns.
 */
export function createOpenPrsPoller(options: OpenPrsPollerOptions = {}): OpenPrsPoller {
  const {
    owner = REPOSITORY_OWNER,
    repo = REPOSITORY_NAME,
    intervalMs = OPEN_PRS_REFRESH_INTERVAL_MS,
    now = () => Date.now(),
  } = options;
  const fetchOpenPrs = options.fetchOpenPrs ?? listOpenPullRequests;

  let pullRequests: OpenPullRequest[] = [];
  let lastError: string | null = null;
  let lastUpdated: Date | null = null;
  let lastAttemptAt: number | null = null;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;

  function refresh(): Promise<void> {
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        pullRequests = await fetchOpenPrs(owner, repo);
        lastError = null;
        lastUpdated = new Date();
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        console.error(`Failed to fetch open pull requests for ${owner}/${repo}:`, error);
      } finally {
        lastAttemptAt = now();
        inFlight = null;
      }
    })();

    return inFlight;
  }

  function start(): void {
    if (timer) return;
    void refresh();
    timer = setInterval(() => void refresh(), intervalMs);
    // Never keep the process alive just for the refresh timer.
    timer.unref();
  }

  function stop(): void {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  async function getPullRequests(): Promise<OpenPullRequest[]> {
    if (inFlight) {
      await inFlight;
    } else if (lastAttemptAt === null || now() - lastAttemptAt >= intervalMs) {
      await refresh();
    }
    return pullRequests;
  }

  return {
    refresh,
    start,
    stop,
    getPullRequests,
    getLastError: () => lastError,
    getLastUpdated: () => lastUpdated,
  };
}

/** A dropdown in the UI that lets the user pick one of the open pull requests. */
export interface PrDropdown {
  /** DOM id of the `<select>` element, also used as the Datastar patch selector. */
  id: string;
  /** Datastar signal bound to the `<select>`, in camelCase (e.g. `prAgentUrl`). */
  signal: string;
  /** Placeholder shown when no pull request is selected. */
  placeholder: string;
}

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

/** Looks up the dropdown definition for a signal name. Throws when unknown. */
export function getPrDropdown(signal: string): PrDropdown {
  const dropdown = PR_DROPDOWNS.find((candidate) => candidate.signal === signal);
  if (!dropdown) {
    throw new Error(`No PR dropdown defined for signal "${signal}".`);
  }
  return dropdown;
}

/** Converts a camelCase Datastar signal name into the kebab-case attribute key. */
function kebabCase(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/**
 * Renders the `<option>` elements of a PR dropdown for the given open pull requests.
 *
 * The first option is always a placeholder with an empty value, so submitting a form
 * without picking a pull request still triggers the "please select" message. The
 * option matching `selectedUrl` (the value currently held in the form's signal) gets
 * the `selected` attribute, so a periodic refresh never clears the user's selection.
 */
export function renderPrOptions(
  pullRequests: OpenPullRequest[],
  placeholder: string,
  selectedUrl = ''
): string {
  const hasSelection = pullRequests.some((pr) => pr.url === selectedUrl);
  const options = [
    `<option value=""${hasSelection ? '' : ' selected'}>${escapeHtml(placeholder)}</option>`,
  ];

  for (const pr of pullRequests) {
    const label = `#${pr.number} — ${pr.title}${pr.draft ? ' (draft)' : ''}`;
    const selected = pr.url === selectedUrl ? ' selected' : '';
    options.push(`<option value="${escapeHtml(pr.url)}"${selected}>${escapeHtml(label)}</option>`);
  }

  return options.join('');
}

/**
 * Renders a `<select>` that lets the user pick one of the open pull requests. The
 * element's id doubles as the target of the `datastar-patch-elements` event that
 * replaces its options whenever the list of open pull requests changes.
 */
export function renderPrSelect(dropdown: PrDropdown, pullRequests: OpenPullRequest[] = []): string {
  const attribute = kebabCase(dropdown.signal);
  const options = renderPrOptions(pullRequests, dropdown.placeholder);
  return (
    `<select id="${escapeHtml(dropdown.id)}" class="form-select" data-signals:${attribute}="''" ` +
    `data-bind:${attribute}>${options}</select>`
  );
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
  return dropdowns
    .map((dropdown) =>
      patchElementsEvent(
        `#${dropdown.id}`,
        renderPrOptions(
          pullRequests,
          dropdown.placeholder,
          String(signals[dropdown.signal] ?? '').trim()
        )
      )
    )
    .join('');
}

/**
 * Reads the signals Datastar sends along with a `GET` request. They arrive as a JSON
 * object in the `datastar` query parameter. Returns `{}` when absent or malformed.
 */
export function readDatastarSignals(query: unknown): Record<string, unknown> {
  const raw = (query as Record<string, unknown> | undefined)?.['datastar'];
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
