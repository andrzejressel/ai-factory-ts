# Web Server (`src/agents/web-server/`)

## Purpose

A small **Express** web server that exposes a browser UI for **all** agents in the project. It serves a [Datastar](https://data-star.dev/docs.md) page with one form per agent; submitting a form triggers the corresponding `run*` function in the background.

The PR-related forms show a **dropdown of the repository's open pull requests**, refreshed from GitHub every minute, so PR URLs never have to be pasted by hand.

## Entry point

- `src/agents/web-server/index.ts` — the Express app and routes (serves the page rendered from `page.html`).
- `src/agents/web-server/page.html` — the Bootstrap 5 page template (one card/form per agent, `{{prSelect:<signal>}}` placeholders for PR dropdowns, `{{openPrsRefreshSeconds}}` for the refresh interval).
- `src/agents/web-server/page.ts` — `renderPage()` / `renderPrSelects()` (fills the template placeholders), `PAGE_TEMPLATE_PATH`, `BOOTSTRAP_VENDOR_DIR`.
- `src/agents/web-server/page.test.ts` — unit tests for the page rendering.
- `src/agents/web-server/open-prs.ts` — open-PR polling/cache, PR dropdown rendering, Datastar signal parsing.
- `src/agents/web-server/open-prs.test.ts` — unit tests for the above.
- `src/agents/web-server/html.ts` — `escapeHtml()`, `alertFragment()` (Bootstrap alert status fragment) and `patchElementsEvent()` (Datastar SSE event builder).

## What it does

1. **Starts an Express app** (`express.json()` middleware) listening on `PORT` (`process.env.PORT`, default `3000`). Logs `Server running at http://localhost:<PORT>/`.
2. **Runs the PostgreSQL migrations before anything else** — `start()` awaits `runMigrations()` (from `src/database/run-migrations.ts`) so every pending SQL migration in `src/database/migrations/` is applied on server startup. Migrations are idempotent, so a restart with an up-to-date database just logs `Database is already up to date.`. If the database is unreachable the server logs `Fatal error: …` and exits with code `1` instead of serving a broken UI.
3. **Registers error handling** on the HTTP server — on error, logs it and exits with code `1`.
4. **Polls the open pull requests** — `createOpenPrsPoller()` (from `open-prs.ts`) fetches `listOpenPullRequests('andrzejressel', 'ai-factory-ts')` at server start and then every `OPEN_PRS_REFRESH_INTERVAL_MS` (60 s, `timer.unref()` so it never keeps the process alive). Concurrent refreshes share one in-flight request; a failed refresh logs the error and **keeps the previously fetched list** (it never empties the dropdowns).
5. **`GET /`** — serves the Bootstrap 5 page rendered by `renderPage()` (`page.ts`) from the separate template file `page.html`. The page loads the Datastar script from CDN, the Bootstrap stylesheet from `/vendor/bootstrap.min.css`, and contains one **card** per agent (see the table below), each with its own status container (`#<agent>-status`) that receives the SSE status fragment (`alertFragment()` renders it as a Bootstrap `alert`). The PR cards contain a `<select class="form-select">` whose options are rendered server-side from the cached open PR list (`renderPrSelect()`); the template's `{{prSelect:<signal>}}` placeholders are replaced by `renderPrSelects()`. The `<body>` carries `data-on-interval__duration.{{openPrsRefreshSeconds}}s.leading="@get('/open-prs')"` (60 s), so the browser re-requests the options every minute. Each `<form>` carries the `data-on:submit` handler **and** a `data-indicator:<agent>-busy` signal, and its submit button has `data-attr:disabled="$<agent>Busy"`, so it is disabled while its request is in flight. Datastar matches the SSE `started`/`finished` events of an action against the id of the element the action was triggered on (it auto-assigns an id when missing), so `data-indicator` must live on the same element as `data-on:submit` — not on the button.
6. **`GET /vendor/*`** — static route (`express.static(BOOTSTRAP_VENDOR_DIR)`) serving Bootstrap's `dist/css` from the installed `bootstrap` npm package, so the page has no CDN dependency for styling.
7. **`GET /open-prs`** — returns one `datastar-patch-elements` event per PR dropdown (`selector #<select-id>`, `mode inner`), replacing the `<option>` list with the current open PRs. It reads the page signals Datastar sends in the `datastar` query parameter (`readDatastarSignals()`) so each dropdown keeps its **current selection** (`selected` attribute on the matching option) and is not reset by a refresh.
8. **One `POST` route per agent** — reads the form values from the JSON body, validates that required values are present (replying with a Datastar fragment telling the user what is missing), otherwise replies with an "agent started" fragment and calls the agent's `run*` function **in the background** (not awaited), logging success/failure to the server console.

## Page template (`page.html`)

The HTML lives in `src/agents/web-server/page.html` (not in a TypeScript string). `page.ts` reads it once at module load and substitutes:

- `{{prSelect:<signal>}}` — replaced with the `<select>` rendered by `renderPrSelect(getPrDropdown(signal), pullRequests)`. An unknown signal throws, so a typo fails loudly.
- `{{openPrsRefreshSeconds}}` — replaced with the refresh interval in seconds (`OPEN_PRS_REFRESH_INTERVAL_MS / 1000`, i.e. `60`).

The page is styled with Bootstrap 5 utility classes (`card`, `form-control`, `form-select`, `btn btn-primary`, `alert`, `badge`, `row`/`col`, `text-body-secondary`); no Bootstrap JavaScript is needed, so only the stylesheet is served.

## Agent inputs

| Route                  | Agent                     | Form fields (signals)                   | Calls                        |
| ---------------------- | ------------------------- | --------------------------------------- | ---------------------------- |
| `POST /research`       | Research agent            | `prompt` (textarea)                     | `runResearchAgent(prompt)`   |
| `POST /agents-update`  | AGENTS.md update agent    | _(no input — button only)_              | `runAgentsUpdateAgent()`     |
| `POST /pr-agent`       | PR agent                  | `prAgentUrl` (PR dropdown), `prAgentCommand` (textarea) | `runPrAgent(prUrl, command)` |
| `POST /pr-merge-main`  | PR merge-main agent       | `prMergeMainUrl` (PR dropdown)          | `runPrMergeMain(prUrl)`      |
| `POST /pr-fix-failed-actions` | PR fix-failed-actions | `prFixFailedActionsUrl` (PR dropdown) | `runPrFixFailedActions(prUrl)` |
| `POST /pr-review`      | PR review agent           | `prReviewUrl` (PR dropdown)             | `runPrReviewAgent(prUrl)`    |
| `POST /issue-refiner`  | Issue refiner agent       | `issueRefinerUrl` (input)               | `runIssueRefinerAgent(issueUrl)` |

### PR dropdowns

`PR_DROPDOWNS` in `open-prs.ts` lists the four dropdowns (one per PR agent):

| Dropdown id                 | Signal                  |
| --------------------------- | ----------------------- |
| `pr-agent-url`              | `prAgentUrl`            |
| `pr-merge-main-url`         | `prMergeMainUrl`        |
| `pr-fix-failed-actions-url` | `prFixFailedActionsUrl` |
| `pr-review-url`             | `prReviewUrl`           |

Each `<select>` has the same id as the Datastar patch selector, and its `<option>` values are the full PR URLs, so the existing per-agent `POST` routes work unchanged. The first option is always a placeholder with an empty value (`Select an open PR…`), so submitting without picking a PR still triggers the "please enter a PR URL first" validation fragment. Options are labelled `#<number> — <title>` (plus ` (draft)` for draft PRs) and HTML-escaped.

### Reading body fields

`readField(body, keys)` returns the first non-empty trimmed string among the given keys. Because Datastar sends **all** signals defined on the page in one JSON body, each route also accepts the generic `prUrl` / `command` / `issueUrl` keys (the form's own per-form signal names take precedence). This keeps the endpoints usable from a plain `curl` / programmatic call as well as from the forms.

Note: signal keys written with hyphens in HTML (`data-signals:pr-agent-url`) become camelCase signals (`$prAgentUrl`) in Datastar, which is why the routes read camelCase keys.

## Datastar response format

`patchElementsEvent(selector, html)` (in `html.ts`) builds a `datastar-patch-elements` event with `selector`, `mode inner`, and an `elements` line. The `html` argument must be a single line. `escapeHtml()` escapes `&`, `<`, `>`, `"` and collapses newlines into spaces before values are interpolated into HTML. `alertFragment(variant, message)` builds the Bootstrap alert (`<div class="alert alert-<variant> …">`) used for every status fragment (validation errors use `danger`, "agent started" uses `success`); it escapes the message itself. `sendFragment()` wraps the event builder and `sendEvents()` sends several events at once (`GET /open-prs`).

## What it changes

- **Does not modify repository files.** It only serves HTTP responses.
- Indirectly triggers agents (which clone the repo into a Docker sandbox, modify it, commit and open/update PRs or issues) when a form is submitted.
- Read-only GitHub access: `GET /open-prs` and the page itself list open pull requests via the GitHub REST API (`pulls.list`).
- **Applies database migrations on startup** — `runMigrations()` writes to the PostgreSQL `schema_migrations` table and creates/alters the tables described by `src/database/migrations/*.sql` (currently `agent_runs`).

## Dependencies

- `express` — HTTP server and routing (also serves Bootstrap's stylesheet from `/vendor`)
- `bootstrap` — Bootstrap 5 CSS (imported as an npm dependency; `page.ts` resolves `bootstrap/dist/css/bootstrap.min.css` via `import.meta.resolve` and `express.static` serves that directory under `/vendor`)
- `../../database/run-migrations.ts` — `runMigrations()`, applied on startup (uses `node-pg-migrate`)
- `../../github.ts` — `listOpenPullRequests(owner, repo)` (GitHub REST API, needs `GITHUB_TOKEN`)
- `../research/research.ts` — `runResearchAgent`
- `../agents-update/agents-update.ts` — `runAgentsUpdateAgent`
- `../pr-agent/pr-agent.ts` — `runPrAgent`
- `../pr-merge-main/pr-merge-main.ts` — `runPrMergeMain`
- `../pr-fix-failed-actions/pr-fix-failed-actions.ts` — `runPrFixFailedActions`
- `../pr-review/pr-review.ts` — `runPrReviewAgent`
- `../issue-refiner/issue-refiner.ts` — `runIssueRefinerAgent`
- Datastar (loaded client-side from `https://cdn.jsdelivr.net/gh/starfederation/datastar@v1.0.5/...`) — the page is served by this server, and `data-star.dev:443` is whitelisted in `config.yaml` for sandboxes. Note: if fetching `datastar.js` returns an `Approval required for ...` message in the body, the jsDelivr host is not whitelisted for sandboxes — use the provided docs at <https://data-star.dev/docs.md> instead (see the Sandbox Network Whitelisting section of the root `AGENTS.md`)
- Environment variables: `PORT` (optional, default `3000`); the agents themselves require `COMMANDCODE_API_KEY` and `GITHUB_TOKEN` (plus `POSTGRES_CONNECTION_STRING` for checkpointers). `GITHUB_TOKEN` is also needed for the open-PR list; without it the dropdowns just show the placeholder and the failure is logged.
- Run configuration: `.run/Web server.run.xml` (runs `agents/web-server/index.ts` from `src/` with `--env-file=$ProjectFileDir$/.env`)

## Notes

- Agents take a long time, so they run in the background; their output is **not** streamed back to the browser — progress is only logged on the server console.
- The open-PR list is polled on the **server** (every 60 s) and additionally re-requested by the browser every 60 s via `data-on-interval`; the `GET /open-prs` handler only refetches when the cache is older than the interval or empty, so GitHub is hit at most once per minute no matter how many tabs are open.
- Only open PRs of `andrzejressel/ai-factory-ts` are listed (`REPOSITORY_OWNER` / `REPOSITORY_NAME` in `open-prs.ts` — the same repo the agents work on, see `src/config.ts`). Closed/merged PRs drop out of the dropdown on the next refresh.
- There are no dedicated npm scripts for this server; start it with the IDE run configuration (`.run/Web server.run.xml`) or directly from the repo root with `node src/agents/web-server/index.ts` (Node runs the TypeScript sources directly — no build step needed) plus the required env vars (e.g. `--env-file=.env`).
- Unit tests for the polling/cache and dropdown rendering run as part of `npm test` (`open-prs.test.ts`), as do the page rendering tests (`page.test.ts`).
- Follow the root `AGENTS.md` conventions; this server is a thin UI wrapper around the agents.
