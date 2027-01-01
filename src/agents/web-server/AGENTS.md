# Web Server (`src/agents/web-server/`)

## Purpose

A small **Express** web server that exposes a browser UI for **all** agents in the project. It serves a [Datastar](https://data-star.dev/docs.md) page with one form per agent; submitting a form triggers the corresponding `run*` function in the background.

The PR-related forms show a **dropdown of the repository's open pull requests**, refreshed from GitHub every minute, so PR URLs never have to be pasted by hand.

## Entry point

- `src/agents/web-server/index.ts` — the Express app, routes, and the HTML page.
- `src/agents/web-server/open-prs.ts` — open-PR polling/cache, PR dropdown rendering, Datastar signal parsing.
- `src/agents/web-server/open-prs.test.ts` — unit tests for the above.
- `src/agents/web-server/html.ts` — `escapeHtml()` and `patchElementsEvent()` (Datastar SSE event builder).

## What it does

1. **Starts an Express app** (`express.json()` middleware) listening on `PORT` (`process.env.PORT`, default `3000`). Logs `Server running at http://localhost:<PORT>/`.
2. **Runs the PostgreSQL migrations before anything else** — `start()` awaits `runMigrations()` (from `src/database/run-migrations.ts`) so every pending SQL migration in `src/database/migrations/` is applied on server startup. Migrations are idempotent, so a restart with an up-to-date database just logs `Database is already up to date.`. If the database is unreachable the server logs `Fatal error: …` and exits with code `1` instead of serving a broken UI.
3. **Registers error handling** on the HTTP server — on error, logs it and exits with code `1`.
4. **Polls the open pull requests** — `createOpenPrsPoller()` (from `open-prs.ts`) fetches `listOpenPullRequests('andrzejressel', 'ai-factory-ts')` at server start and then every `OPEN_PRS_REFRESH_INTERVAL_MS` (60 s, `timer.unref()` so it never keeps the process alive). Concurrent refreshes share one in-flight request; a failed refresh logs the error and **keeps the previously fetched list** (it never empties the dropdowns).
5. **`GET /`** — serves a single HTML page that loads the Datastar script from CDN and contains one form per agent (see the table below), each with its own status container (`#<agent>-status`) that receives the SSE status fragment. The PR forms contain a `<select>` whose options are rendered server-side from the cached open PR list (`renderPrSelect()`). The `<body>` carries `data-on-interval__duration.60s.leading="@get('/open-prs')"`, so the browser re-requests the options every minute.
6. **`GET /open-prs`** — returns one `datastar-patch-elements` event per PR dropdown (`selector #<select-id>`, `mode inner`), replacing the `<option>` list with the current open PRs. It reads the page signals Datastar sends in the `datastar` query parameter (`readDatastarSignals()`) so each dropdown keeps its **current selection** (`selected` attribute on the matching option) and is not reset by a refresh.
7. **One `POST` route per agent** — reads the form values from the JSON body, validates that required values are present (replying with a Datastar fragment telling the user what is missing), otherwise replies with an "agent started" fragment and calls the agent's `run*` function **in the background** (not awaited), logging success/failure to the server console.
8. **`POST /meta-agent`** — the **meta agent** route. Unlike the other routes it does not call an agent directly: it first `await`s `selectAgent(prompt)` (see `src/agents/meta-agent/`) which asks the LLM which agent should handle the prompt and with which arguments. The response fragment then shows **which agent was selected and with which arguments** (`renderAgentSelectionHtml(selection)`), followed by the "started" line; the selected agent is then run in the background via `runSelectedAgent(selection)`. If the selection fails (no agent chosen, missing/malformed required argument) the fragment shows the error message instead and no agent is started.

## Agent inputs

| Route                  | Agent                     | Form fields (signals)                   | Calls                        |
| ---------------------- | ------------------------- | --------------------------------------- | ---------------------------- |
| `POST /meta-agent`     | Meta agent (router)       | `metaAgentPrompt` (textarea)            | `selectAgent(prompt)` then `runSelectedAgent(selection)` |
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

`patchElementsEvent(selector, html)` (in `html.ts`) builds a `datastar-patch-elements` event with `selector`, `mode inner`, and an `elements` line. The `html` argument must be a single line. `escapeHtml()` escapes `&`, `<`, `>`, `"` and collapses newlines into spaces before values are interpolated into HTML. `sendFragment()` wraps that builder and `sendEvents()` sends several events at once (`GET /open-prs`).

## What it changes

- **Does not modify repository files.** It only serves HTTP responses.
- Indirectly triggers agents (which clone the repo into a Docker sandbox, modify it, commit and open/update PRs or issues) when a form is submitted.
- Read-only GitHub access: `GET /open-prs` and the page itself list open pull requests via the GitHub REST API (`pulls.list`).
- **Applies database migrations on startup** — `runMigrations()` writes to the PostgreSQL `schema_migrations` table and creates/alters the tables described by `src/database/migrations/*.sql` (currently `agent_runs`).

## Dependencies

- `express` — HTTP server and routing
- `../../database/run-migrations.ts` — `runMigrations()`, applied on startup (uses `node-pg-migrate`)
- `../../github.ts` — `listOpenPullRequests(owner, repo)` (GitHub REST API, needs `GITHUB_TOKEN`)
- `../research/research.ts` — `runResearchAgent`
- `../agents-update/agents-update.ts` — `runAgentsUpdateAgent`
- `../pr-agent/pr-agent.ts` — `runPrAgent`
- `../pr-merge-main/pr-merge-main.ts` — `runPrMergeMain`
- `../pr-fix-failed-actions/pr-fix-failed-actions.ts` — `runPrFixFailedActions`
- `../pr-review/pr-review.ts` — `runPrReviewAgent`
- `../issue-refiner/issue-refiner.ts` — `runIssueRefinerAgent`
- `../meta-agent/meta-agent.ts` — `selectAgent`, `runSelectedAgent`, `renderAgentSelectionHtml` (the `POST /meta-agent` route)
- Datastar (loaded client-side from `https://cdn.jsdelivr.net/gh/starfederation/datastar@v1.0.5/...`) — the page is served by this server, and `data-star.dev:443` is whitelisted in `config.yaml` for sandboxes. Note: if fetching `datastar.js` returns an `Approval required for ...` message in the body, the jsDelivr host is not whitelisted for sandboxes — use the provided docs at <https://data-star.dev/docs.md> instead (see the Sandbox Network Whitelisting section of the root `AGENTS.md`)
- Environment variables: `PORT` (optional, default `3000`); the agents themselves require `COMMANDCODE_API_KEY` and `GITHUB_TOKEN` (plus `POSTGRES_CONNECTION_STRING` for checkpointers). `GITHUB_TOKEN` is also needed for the open-PR list; without it the dropdowns just show the placeholder and the failure is logged.
- Run configuration: `.run/Web server.run.xml` (runs `agents/web-server/index.ts` from `src/` with `--env-file=$ProjectFileDir$/.env`)

## Notes

- Agents take a long time, so they run in the background; their output is **not** streamed back to the browser — progress is only logged on the server console.
- The open-PR list is polled on the **server** (every 60 s) and additionally re-requested by the browser every 60 s via `data-on-interval`; the `GET /open-prs` handler only refetches when the cache is older than the interval or empty, so GitHub is hit at most once per minute no matter how many tabs are open.
- Only open PRs of `andrzejressel/ai-factory-ts` are listed (`REPOSITORY_OWNER` / `REPOSITORY_NAME` in `open-prs.ts` — the same repo the agents work on, see `src/config.ts`). Closed/merged PRs drop out of the dropdown on the next refresh.
- There are no dedicated npm scripts for this server; start it with the IDE run configuration (`.run/Web server.run.xml`) or directly from the repo root with `node src/agents/web-server/index.ts` (Node runs the TypeScript sources directly — no build step needed) plus the required env vars (e.g. `--env-file=.env`).
- Unit tests for the polling/cache and dropdown rendering run as part of `npm test` (`open-prs.test.ts`).
- Follow the root `AGENTS.md` conventions; this server is a thin UI wrapper around the agents.
