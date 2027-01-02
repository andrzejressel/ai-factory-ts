import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OpenPullRequest } from '../../github.ts';
import { getPrDropdown, OPEN_PRS_REFRESH_INTERVAL_MS, renderPrSelect } from './open-prs.ts';

/**
 * Absolute path of the HTML page template (`page.html`), resolved relative to this
 * module so it is found no matter which directory the process was started from.
 */
export const PAGE_TEMPLATE_PATH = fileURLToPath(new URL('./page.html', import.meta.url));

/**
 * Directory holding the Bootstrap distribution (`node_modules/bootstrap/dist/css`),
 * served under `/vendor` so the page does not depend on a CDN.
 */
export const BOOTSTRAP_VENDOR_DIR = dirname(
  fileURLToPath(import.meta.resolve('bootstrap/dist/css/bootstrap.min.css'))
);

const PAGE_TEMPLATE = readFileSync(PAGE_TEMPLATE_PATH, 'utf8');

/** Placeholder in `page.html` replaced with a PR dropdown `<select>`. */
const PR_SELECT_PLACEHOLDER = /\{\{prSelect:([A-Za-z0-9]+)\}\}/g;

/** Placeholder in `page.html` replaced with the open-PR refresh interval in seconds. */
const REFRESH_SECONDS_PLACEHOLDER = '{{openPrsRefreshSeconds}}';

/**
 * Replaces every `{{prSelect:<signal>}}` placeholder of the template with a `<select>`
 * bound to that PR dropdown signal. Unknown signals throw, so a typo in the template
 * fails loudly instead of rendering a broken form.
 */
export function renderPrSelects(template: string, pullRequests: OpenPullRequest[]): string {
  return template.replace(PR_SELECT_PLACEHOLDER, (_placeholder, signal: string) =>
    renderPrSelect(getPrDropdown(signal), pullRequests)
  );
}

export interface RenderPageOptions {
  /** Open pull requests used to fill the PR dropdowns. Defaults to none. */
  pullRequests?: OpenPullRequest[];
  /** How often the browser refreshes the PR dropdowns. Defaults to one minute. */
  openPrsRefreshIntervalMs?: number;
}

/**
 * Renders the Bootstrap page served at `GET /` from `page.html`, filling in the PR
 * dropdowns and the browser-side refresh interval.
 */
export function renderPage(options: RenderPageOptions = {}): string {
  const { pullRequests = [], openPrsRefreshIntervalMs = OPEN_PRS_REFRESH_INTERVAL_MS } = options;

  return renderPrSelects(PAGE_TEMPLATE, pullRequests).replaceAll(
    REFRESH_SECONDS_PLACEHOLDER,
    String(openPrsRefreshIntervalMs / 1000)
  );
}
