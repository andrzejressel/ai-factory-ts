# Web Server (`src/agents/web-server/`)

## Purpose

A small **Express** web server that exposes a browser UI for **all** agents in the project. It serves a [Datastar](https://data-star.dev/docs.md) page with one form per agent; submitting a form triggers the corresponding `run*` function in the background.

## Entry point

- `src/agents/web-server/index.ts` — the entire server (single file).

## What it does

1. **Starts an Express app** (`express.json()` middleware) listening on `PORT` (`process.env.PORT`, default `3000`). Logs `Server running at http://localhost:<PORT>/`.
2. **Registers error handling** on the HTTP server — on error, logs it and exits with code `1`.
3. **`GET /`** — serves a single HTML page that loads the Datastar script from jsDelivr **in the browser** (the sandbox never fetches it) and contains one form per agent (see the table below), each with its own status container (`#<agent>-status`) that receives the SSE status fragment.
4. **One `POST` route per agent** — reads the form values from the JSON body, validates that required values are present (replying with a Datastar fragment telling the user what is missing), otherwise replies with an "agent started" fragment and calls the agent's `run*` function **in the background** (not awaited), logging success/failure to the server console.

## Agent inputs

| Route                  | Agent                     | Form fields (signals)                   | Calls                        |
| ---------------------- | ------------------------- | --------------------------------------- | ---------------------------- |
| `POST /research`       | Research agent            | `prompt` (textarea)                     | `runResearchAgent(prompt)`   |
| `POST /agents-update`  | AGENTS.md update agent    | _(no input — button only)_              | `runAgentsUpdateAgent()`     |
| `POST /pr-agent`       | PR agent                  | `prAgentUrl` (input), `prAgentCommand` (textarea) | `runPrAgent(prUrl, command)` |
| `POST /pr-merge-main`  | PR merge-main agent       | `prMergeMainUrl` (input)                | `runPrMergeMain(prUrl)`      |
| `POST /pr-fix-failed-actions` | PR fix-failed-actions | `prFixFailedActionsUrl` (input)   | `runPrFixFailedActions(prUrl)` |
| `POST /pr-review`      | PR review agent           | `prReviewUrl` (input)                   | `runPrReviewAgent(prUrl)`    |
| `POST /issue-refiner`  | Issue refiner agent       | `issueRefinerUrl` (input)               | `runIssueRefinerAgent(issueUrl)` |

### Reading body fields

`readField(body, keys)` returns the first non-empty trimmed string among the given keys. Because Datastar sends **all** signals defined on the page in one JSON body, each route also accepts the generic `prUrl` / `command` / `issueUrl` keys (the form's own per-form signal names take precedence). This keeps the endpoints usable from a plain `curl` / programmatic call as well as from the forms.

Note: signal keys written with hyphens in HTML (`data-signals:pr-agent-url`) become camelCase signals (`$prAgentUrl`) in Datastar, which is why the routes read camelCase keys.

## Datastar response format

`sendFragment(res, selector, html)` writes a `text/event-stream` response containing a `datastar-patch-elements` event with `selector`, `mode inner`, and `elements` lines. The `html` argument must be a single line. `escapeHtml()` escapes `&`, `<`, `>`, `"` and collapses newlines into spaces before values are interpolated into HTML.

## What it changes

- **Does not modify repository files.** It only serves HTTP responses.
- Indirectly triggers agents (which clone the repo into a Docker sandbox, modify it, commit and open/update PRs or issues) when a form is submitted.

## Dependencies

- `express` — HTTP server and routing
- `../research/research.ts` — `runResearchAgent`
- `../agents-update/agents-update.ts` — `runAgentsUpdateAgent`
- `../pr-agent/pr-agent.ts` — `runPrAgent`
- `../pr-merge-main/pr-merge-main.ts` — `runPrMergeMain`
- `../pr-fix-failed-actions/pr-fix-failed-actions.ts` — `runPrFixFailedActions`
- `../pr-review/pr-review.ts` — `runPrReviewAgent`
- `../issue-refiner/issue-refiner.ts` — `runIssueRefinerAgent`
- Datastar (loaded client-side from `https://cdn.jsdelivr.net/gh/starfederation/datastar@v1.0.5/...`) — the page is served by this server, and `data-star.dev:443` is whitelisted in `config.yaml` for sandboxes
- Environment variables: `PORT` (optional, default `3000`); the agents themselves require `COMMANDCODE_API_KEY` and `GITHUB_TOKEN` (plus `POSTGRES_CONNECTION_STRING` for checkpointers)
- Run configuration: `.run/Web server.run.xml` (runs `agents/web-server/index.ts` from `src/` with `--env-file=$ProjectFileDir$/.env`)

### Getting Datastar inside a sandbox

Sandbox network access is whitelisted (see `config.yaml` and the root `AGENTS.md` "Sandbox Network Whitelisting" section), and `cdn.jsdelivr.net` is **not** on the whitelist — do **not** try to download `datastar.js` from jsDelivr inside a sandbox. Instead:

- Use GitHub, which sandboxes can access: the Datastar repo is `https://github.com/starfederation/datastar` (tag `v1.0.5`), with the bundle at `https://raw.githubusercontent.com/starfederation/datastar/v1.0.5/bundles/datastar.js` (or `git clone --branch v1.0.5 https://github.com/starfederation/datastar.git`).
- Read the Datastar docs at `https://data-star.dev/docs.md` (linked from the root `AGENTS.md` agent directory table).

## Notes

- Agents take a long time, so they run in the background; their output is **not** streamed back to the browser — progress is only logged on the server console.
- There are no tests or dedicated npm scripts for this server; start it with the IDE run configuration (`.run/Web server.run.xml`) or directly from the repo root with `node src/agents/web-server/index.ts` (Node runs the TypeScript sources directly — no build step needed) plus the required env vars (e.g. `--env-file=.env`).
- Follow the root `AGENTS.md` conventions; this server is a thin UI wrapper around the agents.
