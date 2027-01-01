# Web Server (`src/agents/web-server/`)

## Purpose

A small **Express** web server that exposes a browser UI for the research agent. It serves a [Datastar](https://data-star.dev/docs.md) demo page with a textarea and a "Send" button; submitting the form triggers `runResearchAgent()` in the background.

## Entry point

- `src/agents/web-server/index.ts` — the entire server (single file).

## What it does

1. **Starts an Express app** (`express.json()` middleware) listening on `PORT` (`process.env.PORT`, default `3000`). Logs `Server running at http://localhost:<PORT>/`.
2. **Registers error handling** on the HTTP server — on error, logs it and exits with code `1`.
3. **`GET /`** — serves a single HTML page that loads the Datastar script from CDN and contains:
   - a greeting form (`data-on:submit="@post('/greet')"`),
   - a research form with a prompt textarea and "Send" button (`data-on:submit="@post('/research')"`),
   - an empty `#research-status` container for status updates.
4. **`POST /greet`** — reads `name` from the JSON body (defaults to `World`) and replies with a Datastar SSE fragment patching `#greeting` with `<h2>Hello, <escaped name>!</h2>`.
5. **`POST /research`** — reads `prompt` from the JSON body:
   - If empty, responds with a Datastar fragment telling the user to enter a prompt first.
   - Otherwise responds with a "Research agent started" fragment, then calls `runResearchAgent(prompt)` **in the background** (not awaited), logging success/failure to the server console.

## Datastar response format

`sendFragment(res, selector, html)` writes a `text/event-stream` response containing a `datastar-patch-elements` event with `selector`, `mode inner`, and `elements` lines. The `html` argument must be a single line. `escapeHtml()` escapes `&`, `<`, `>`, `"` and collapses newlines into spaces before values are interpolated into HTML.

## What it changes

- **Does not modify repository files.** It only serves HTTP responses.
- Indirectly triggers the research agent (which clones the repo into a Docker sandbox, modifies it, commits and opens a PR) when a prompt is submitted.

## Dependencies

- `express` — HTTP server and routing
- `../research/research.ts` — `runResearchAgent` (invoked from `POST /research`)
- Datastar (loaded client-side from `https://cdn.jsdelivr.net/gh/starfederation/datastar@v1.0.5/...`) — the page is served by this server, and `data-star.dev:443` is whitelisted in `config.yaml` for sandboxes
- Environment variables: `PORT` (optional, default `3000`); the research agent itself requires `COMMANDCODE_API_KEY` and `GITHUB_TOKEN`
- Run configuration: `.run/Web server.run.xml` (runs `agents/web-server/index.ts` from `src/` with `--env-file=$ProjectFileDir$/.env`)

## Notes

- The research agent takes a long time, so it runs in the background; its output is **not** streamed back to the browser — progress is only logged on the server console.
- There are no tests or dedicated npm scripts for this server; start it with the IDE run configuration (`.run/Web server.run.xml`) or directly from the repo root with `node src/agents/web-server/index.ts` (Node runs the TypeScript sources directly — no build step needed) plus the required env vars (e.g. `--env-file=.env`).
- Follow the root `AGENTS.md` conventions; this server is a thin UI wrapper around the research agent.
