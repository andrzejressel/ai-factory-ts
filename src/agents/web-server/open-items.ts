import { escapeHtml, patchElementsEvent } from './html.ts';

/** How often the cached list of open GitHub items is refreshed. */
export const OPEN_ITEMS_REFRESH_INTERVAL_MS = 60_000;

/** Repository whose open items are listed in the dropdowns. */
export const REPOSITORY_OWNER = 'andrzejressel';
export const REPOSITORY_NAME = 'ai-factory-ts';

/** A GitHub item (pull request or issue) that can be picked in a dropdown. */
export interface OpenItem {
  /** Item number, e.g. `123`. */
  number: number;
  /** Item title. */
  title: string;
  /** Item URL, e.g. `https://github.com/owner/repo/issues/123`. */
  url: string;
}

export interface OpenItemsPollerOptions<T extends OpenItem> {
  /** Repository owner (user or org). Defaults to `REPOSITORY_OWNER`. */
  owner?: string;
  /** Repository name. Defaults to `REPOSITORY_NAME`. */
  repo?: string;
  /** Refresh interval in milliseconds. Defaults to one minute. */
  intervalMs?: number;
  /** Fetcher used to list the open items (e.g. the GitHub REST API). */
  fetchItems: (owner: string, repo: string) => Promise<T[]>;
  /** Clock used to decide whether the cached list is still fresh. Defaults to `Date.now`. */
  now?: () => number;
  /** Noun used in log messages, e.g. `pull requests` or `issues`. */
  itemLabel?: string;
}

export interface OpenItemsPoller<T extends OpenItem> {
  /** Fetches the open items once and updates the cached list. Never throws. */
  refresh(): Promise<void>;
  /** Refreshes immediately and then every `intervalMs`. */
  start(): void;
  /** Stops the periodic refresh. */
  stop(): void;
  /**
   * The open items. Waits for an in-flight refresh, and triggers one when the
   * cached list is missing or older than `intervalMs`, so the first page load is never
   * empty. Never throws.
   */
  getItems(): Promise<T[]>;
  /** Error message of the last failed refresh, or `null` if the last refresh succeeded. */
  getLastError(): string | null;
  /** When the list was last successfully refreshed, or `null` if it never was. */
  getLastUpdated(): Date | null;
}

/**
 * Keeps a cached list of the repository's open GitHub items, refreshed from GitHub
 * every minute. Concurrent refreshes share one request, and a failed refresh keeps
 * the previously fetched list so a transient GitHub error never empties the dropdowns.
 */
export function createOpenItemsPoller<T extends OpenItem>(
  options: OpenItemsPollerOptions<T>
): OpenItemsPoller<T> {
  const {
    owner = REPOSITORY_OWNER,
    repo = REPOSITORY_NAME,
    intervalMs = OPEN_ITEMS_REFRESH_INTERVAL_MS,
    now = () => Date.now(),
    itemLabel = 'items',
    fetchItems,
  } = options;

  let items: T[] = [];
  let lastError: string | null = null;
  let lastUpdated: Date | null = null;
  let lastAttemptAt: number | null = null;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;

  function refresh(): Promise<void> {
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        items = await fetchItems(owner, repo);
        lastError = null;
        lastUpdated = new Date();
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        console.error(`Failed to fetch open ${itemLabel} for ${owner}/${repo}:`, error);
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

  async function getItems(): Promise<T[]> {
    if (inFlight) {
      await inFlight;
    } else if (lastAttemptAt === null || now() - lastAttemptAt >= intervalMs) {
      await refresh();
    }
    return items;
  }

  return {
    refresh,
    start,
    stop,
    getItems,
    getLastError: () => lastError,
    getLastUpdated: () => lastUpdated,
  };
}

/** A dropdown in the UI that lets the user pick one of the open GitHub items. */
export interface Dropdown {
  /** DOM id of the `<select>` element, also used as the Datastar patch selector. */
  id: string;
  /** Datastar signal bound to the `<select>`, in camelCase (e.g. `prAgentUrl`). */
  signal: string;
  /** Placeholder shown when no item is selected. */
  placeholder: string;
}

/** Looks up the dropdown definition for a signal name. Throws when unknown. */
export function getDropdown(dropdowns: Dropdown[], signal: string, kind: string): Dropdown {
  const dropdown = dropdowns.find((candidate) => candidate.signal === signal);
  if (!dropdown) {
    throw new Error(`No ${kind} dropdown defined for signal "${signal}".`);
  }
  return dropdown;
}

/** Converts a camelCase Datastar signal name into the kebab-case attribute key. */
function kebabCase(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/** Default option label: `#<number> — <title>`. */
export function defaultItemLabel(item: OpenItem): string {
  return `#${item.number} — ${item.title}`;
}

/**
 * Renders the `<option>` elements of a dropdown for the given open items.
 *
 * The first option is always a placeholder with an empty value, so submitting a form
 * without picking an item still triggers the "please select" message. The option
 * matching `selectedUrl` (the value currently held in the form's signal) gets the
 * `selected` attribute, so a periodic refresh never clears the user's selection.
 */
export function renderOptions<T extends OpenItem>(
  items: T[],
  placeholder: string,
  selectedUrl = '',
  describe: (item: T) => string = defaultItemLabel
): string {
  const hasSelection = items.some((item) => item.url === selectedUrl);
  const options = [
    `<option value=""${hasSelection ? '' : ' selected'}>${escapeHtml(placeholder)}</option>`,
  ];

  for (const item of items) {
    const selected = item.url === selectedUrl ? ' selected' : '';
    options.push(
      `<option value="${escapeHtml(item.url)}"${selected}>${escapeHtml(describe(item))}</option>`
    );
  }

  return options.join('');
}

/**
 * Renders a `<select>` that lets the user pick one of the open items. The element's id
 * doubles as the target of the `datastar-patch-elements` event that replaces its
 * options whenever the list of open items changes.
 */
export function renderSelect<T extends OpenItem>(
  dropdown: Dropdown,
  items: T[] = [],
  describe: (item: T) => string = defaultItemLabel
): string {
  const attribute = kebabCase(dropdown.signal);
  const options = renderOptions(items, dropdown.placeholder, '', describe);
  return (
    `<select id="${escapeHtml(dropdown.id)}" data-signals:${attribute}="''" ` +
    `data-bind:${attribute}>${options}</select>`
  );
}

/**
 * Builds the Datastar events that replace every dropdown's options with the given open
 * items, preserving the selection held in `signals`.
 */
export function renderOptionsEvents<T extends OpenItem>(
  items: T[],
  signals: Record<string, unknown> = {},
  dropdowns: Dropdown[] = [],
  describe: (item: T) => string = defaultItemLabel
): string {
  return dropdowns
    .map((dropdown) =>
      patchElementsEvent(
        `#${dropdown.id}`,
        renderOptions(
          items,
          dropdown.placeholder,
          String(signals[dropdown.signal] ?? '').trim(),
          describe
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
