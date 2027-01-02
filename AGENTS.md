# AGENTS.md

## Project Overview

This is a TypeScript project (`ai-factory-ts`) that provides a Docker-based sandbox implementation for running agent code. It uses:

- **deepagents** / **langchain** for agent orchestration
- **vitest** for testing
- **TypeScript** (ES modules)

## Key Files

| File                                                        | Purpose                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/agents/research/index.ts`                              | Research agent entry point — prompts for user input, runs `runResearchAgent`                                                                                                                                                                                              |
| `src/agents/research/research.ts`                           | `runResearchAgent()` — takes a user message, creates a Docker sandbox, runs the agent, commits changes, creates a PR; defines the read-only `code-researcher` subagent (`createCodeResearcherSubagent`) used to keep `node_modules` exploration out of the parent context |
| `src/agents/research/research.test.ts`                      | Unit tests for the `code-researcher` subagent wiring (read-only tool set, `task` tool listing, parent keeps full tool set) and for the `researchInstructions` prompt (delegation to `code-researcher`, working-tree-diff/revert rules)                                    |
| `src/agents/agents-update/index.ts`                         | AGENTS.md update agent entry point — runs `runAgentsUpdateAgent`                                                                                                                                                                                                          |
| `src/agents/agents-update/agents-update.ts`                 | `runAgentsUpdateAgent()` — runs the agent with a fixed prompt to review the codebase and update AGENTS.md if required                                                                                                                                                     |
| `src/agents/pr-agent/index.ts`                              | PR agent CLI entry point — prompts for (or accepts CLI args of) a PR URL and command, runs `runPrAgent`                                                                                                                                                                   |
| `src/agents/pr-agent/pr-agent.ts`                           | `runPrAgent()` — takes a PR URL and command, checks out the PR's head branch, runs the agent, commits & pushes                                                                                                                                                            |
| `src/agents/pr-merge-main/index.ts`                         | PR merge-main CLI entry point — prompts for a PR URL, runs `runPrMergeMain` to merge main into the PR branch                                                                                                                                                              |
| `src/agents/pr-merge-main/pr-merge-main.ts`                 | `runPrMergeMain()` — takes a PR URL, merges main into the PR's head branch, resolves conflicts via agent, pushes                                                                                                                                                          |
| `src/agents/pr-fix-failed-actions/index.ts`                 | PR fix-failed-actions CLI entry point — prompts for a PR URL, runs `runPrFixFailedActions` to fix failed CI checks                                                                                                                                                        |
| `src/agents/pr-fix-failed-actions/pr-fix-failed-actions.ts` | `runPrFixFailedActions()` — takes a PR URL, fetches failed GitHub Actions logs, runs agent to fix failures                                                                                                                                                                |
| `src/agents/pr-review/index.ts`                             | PR review CLI entry point — prompts for a PR URL, runs `runPrReviewAgent` to perform code review                                                                                                                                                                          |
| `src/agents/pr-review/pr-review.ts`                         | `runPrReviewAgent()` — takes a PR URL, analyzes the PR changes, outputs structured review comments                                                                                                                                                                        |
| `src/agents/issue-refiner/index.ts`                         | Issue refiner CLI entry point — prompts for (or accepts CLI args of) an issue URL, runs `runIssueRefinerAgent`                                                                                                                                                            |
| `src/agents/issue-refiner/issue-refiner.ts`                 | `runIssueRefinerAgent()` — takes an issue URL, analyzes the issue, adds refinement questions to the issue body                                                                                                                                                            |
| `src/docker-sandbox-sandbox.ts`                             | `DockerSandboxSandbox` class extending `BaseSandbox` — runs commands via the `sbx` CLI                                                                                                                                                                                    |
| `src/utils.ts`                                              | Small helpers: chunk sizes, shell quoting, `formatCode()`, `installDependencies()`                                                                                                                                                                                        |
| `src/git.ts`                                                | Git helpers: `getGitDiff()` (stages all changes, returns staged diff), `getGitDiffOrEmpty()`, `getPrDiff()`, `createPullRequest()`, `updatePrDescription()`                                                                                                               |
| `src/git.test.ts`                                           | Unit tests for `getGitDiff` and `getGitDiffOrEmpty`                                                                                                                                                                                                                       |
| `src/utils/no-changes-report.ts`                            | `summariseNoChanges()`, `formatNoChangesReport()` — report when a research run has an empty diff                                                                                                                                                                          |
| `src/utils/no-changes-report.test.ts`                       | Unit tests for the no-changes report helpers                                                                                                                                                                                                                              |
| `src/github.ts`                                             | `getFileFromRepo()` — fetches file contents from GitHub via the REST API; `listOpenPullRequests()` — lists a repo's open PRs                                                                                                                                              |
| `src/github.test.ts`                                        | Unit tests for `getFileFromRepo` and `listOpenPullRequests`                                                                                                                                                                                                               |
| `src/docker-sandbox-sandbox.ts`                             | `DockerSandboxSandbox` class extending `BaseSandbox` — runs commands via the `sbx` CLI                                                                                                                                                                                    |
| `src/docker-sandbox-sandbox.test.ts`                        | Unit tests for `DockerSandboxSandbox`                                                                                                                                                                                                                                     |
| `src/docker-sandbox-sandbox.int.test.ts`                    | Integration tests using `@langchain/sandbox-standard-tests`                                                                                                                                                                                                               |
| `src/observability.ts`                                      | `traceAgent()` — LangSmith tracing wrapper for agent invocations                                                                                                                                                                                                          |
| `src/config.ts`                                             | `getSandboxKit()`, `getSandboxNetworkUrls()` — loads sandbox config from `config.yaml`                                                                                                                                                                                    |
| `src/llm.ts`                                                | `createSharedModel()` — shared ChatOpenAI model for all agents                                                                                                                                                                                                            |
| `config.yaml`                                               | Sandbox kit and network URL configuration                                                                                                                                                                                                                                 |
| `vitest.integration.config.ts`                              | Vitest config for integration tests (`npm run test:integration`)                                                                                                                                                                                                          |
| `vitest.config.ts`                                          | Vitest config — excludes `*.int.test.ts` from default runs                                                                                                                                                                                                                |
| `package.json`                                              | Scripts and dependencies                                                                                                                                                                                                                                                  |
| `docker-compose.yml`                                        | Docker Compose file for PostgreSQL used with LangGraph checkpointers                                                                                                                                                                                                      |
| `src/langgraph-postgres-checkpointer.ts`                    | Helper to create PostgreSQL-backed LangGraph `PostgresSaver` checkpointers                                                                                                                                                                                                |
| `src/database/pool.ts`                                      | pg connection pool helpers: `createDatabasePool()`, `getSharedDatabasePool()`, `getPostgresConnectionString()`                                                                                                                                                            |
| `src/database/migrations/0001-create-agent-runs.sql`        | SQL migration that creates the `agent_runs` table                                                                                                                                                                                                                         |
| `src/database/agent-run-repository.ts`                      | `AgentRunRepository` — data access abstraction over the `agent_runs` table                                                                                                                                                                                                |
| `src/database/index.ts`                                     | Barrel file re-exporting the whole database layer                                                                                                                                                                                                                         |
| `src/database/migrate.ts`                                   | CLI entry point that applies all pending migrations via node-pg-migrate                                                                                                                                                                                                   |
| `src/database/run-migrations.ts`                            | `runMigrations()` — applies pending SQL migrations (called by `migrate.ts` and by the web server on startup)                                                                                                                                                              |
| `.run/Main.run.xml`                                         | JetBrains run configuration for the research agent (runs `src/agents/research/index.ts`)                                                                                                                                                                                  |
| `.run/PR Main.run.xml`                                      | JetBrains run configuration for the PR agent (runs `src/agents/pr-agent/index.ts`)                                                                                                                                                                                        |
| `.run/PR Merge main.run.xml`                                | JetBrains run configuration for the PR merge-main agent (runs `src/agents/pr-merge-main/index.ts`)                                                                                                                                                                        |

## Sandbox Network Whitelisting

Network access from the sandboxes is whitelisted in `config.yaml` via the `sandbox.networkUrls` list (`host:port` entries). Any domain a sandbox needs to reach must be added there — currently `docs.langchain.com:443`, `api.commandcode.ai:443`, `data-star.dev:443`. The list is loaded by `getSandboxNetworkUrls()` in `src/config.ts` and passed to the Docker sandbox as its network access policy.

Sandboxes can only reach the whitelisted domains listed above. If you see an `Approval required for ...` message in the response body, that means the URL is not whitelisted — rethink how to obtain that data (e.g. use the provided docs or add an npm dependency) instead of retrying the download.

### Datastar

Agents that need Datastar information must **use the provided docs** instead of reading or downloading the Datastar source code:

- Docs: <https://data-star.dev/docs.md> (linked in this file, in the `src/agents/web-server/` row of the Agent Directories table)
- Do **not** try to download `datastar.js` (e.g. `https://cdn.jsdelivr.net/gh/starfederation/datastar@...`) or read the Datastar repository source — those hosts are not whitelisted and the download will fail.
- If the Datastar bundle is genuinely needed in code, add it as an npm dependency (`@starfederation/datastar`) rather than fetching it at runtime.

## LangGraph PostgreSQL Checkpointer

To use PostgreSQL as a LangGraph checkpointer for state persistence across agent runs:

1. Start the PostgreSQL database:

   ```bash
   docker-compose up -d
   ```

2. Create a checkpointer in your agent code:

   ```ts
   import { createPostgresCheckpointer } from './langgraph-postgres-checkpointer.ts';

   const checkpointer = createPostgresCheckpointer(
     'postgresql://langgraph:langgraph@localhost:5432/langgraph'
   );
   ```

3. Pass it when compiling your LangGraph graph:

   ```ts
   const graph = new StateGraph({ ... })
     .addNode(...)
     .addEdge(...)
     .compile({ checkpointer });
   ```

4. Use a `thread_id` in the config to persist state across runs:

   ```ts
   const config = { configurable: { thread_id: 'my-thread-1' } };
   await graph.invoke({ messages: [...] }, config);
   ```

See `src/langgraph-postgres-checkpointer.ts` for full usage examples, including using an existing `pg.Pool`.

### Database Tables Created by LangChain

When using the LangGraph PostgreSQL checkpointer, the following tables are automatically created in the database:

- **`checkpoint_migrations`** — Tracks schema migration version (`v integer primary key`).
- **`checkpoints`** — Stores checkpoint state per thread/namespace/checkpoint ID (`thread_id`, `checkpoint_ns`, `checkpoint_id`, `parent_checkpoint_id`, `type`, `checkpoint jsonb`, `metadata jsonb`).
- **`checkpoint_blobs`** — Stores binary blob data for channels (`thread_id`, `checkpoint_ns`, `channel`, `version`, `type`, `blob bytea`).
- **`checkpoint_writes`** — Stores write operations for tasks (`thread_id`, `checkpoint_ns`, `checkpoint_id`, `task_id`, `idx`, `channel`, `type`, `blob bytea`, `task_path`).

All tables are owned by the `langgraph` database user.

## Database Layer (`src/database/`)

In addition to the LangGraph checkpointer tables, the project has its own small database layer for application data:

- **Migrations** use [node-pg-migrate](https://github.com/node-pg-migrate/node-pg-migrate). Migration files are plain `.sql` files under `src/database/migrations/`, named with a numeric prefix (e.g. `0001-create-agent-runs.sql`). Add new migrations by creating new numbered SQL files.
- `src/database/pool.ts` provides `createDatabasePool()` (new `Pool`), `getSharedDatabasePool()` (lazy process-wide pool), `closeSharedDatabasePool()`, and `getPostgresConnectionString()` (reads `POSTGRES_CONNECTION_STRING`, defaulting to the docker-compose connection string).
- `src/database/agent-run-repository.ts` holds `AgentRunRepository`, the data access abstraction over the `agent_runs` table (`create`, `findById`, `findByAgent`, `findByThreadId`, `findAll`, `update`, `updateStatus`, `delete`). Ids are UUIDv7 via the `uuidv7` package.
- `src/database/index.ts` re-exports everything from the layer.
- `src/database/run-migrations.ts` exposes `runMigrations()` — applies all pending migrations via node-pg-migrate (idempotent). The migrations directory is resolved relative to the module (`MIGRATIONS_DIR`), so it works from any working directory.
- `src/database/migrate.ts` is the CLI entry point that applies pending migrations via node-pg-migrate (a thin wrapper around `runMigrations()`).

Apply migrations with the CLI entry point (`src/database/migrate.ts`):

```bash
node --env-file=.env src/database/migrate.ts
```

or from the IDE via the `Database migrations` run configuration. The web server (`src/agents/web-server/index.ts`) also runs `runMigrations()` **automatically on startup**, before it starts listening, so the schema is always up to date when the server runs.

### `agent_runs` table

Created by migration `0001-create-agent-runs`:

| Column       | Type          | Notes                                                              |
| ------------ | ------------- | ------------------------------------------------------------------ |
| `id`         | `uuid`        | Primary key (UUIDv7)                                               |
| `agent`      | `text`        | Agent name, e.g. `research` (indexed)                              |
| `thread_id`  | `text`        | Optional LangGraph thread id (indexed)                             |
| `status`     | `text`        | `pending` / `running` / `succeeded` / `failed` (default `pending`) |
| `created_at` | `timestamptz` | Defaults to `now()`                                                |
| `updated_at` | `timestamptz` | Defaults to `now()`, bumped by repository updates                  |

## IDE Run Configurations (`.run/`)

The `.run/` directory contains JetBrains IDE run configurations that let you launch agents directly from the IDE:

| Configuration           | Agent                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `Main`                  | Research agent — creates a Docker sandbox, runs an agent on user input                            |
| `PR Main`               | PR agent — prompts for (or accepts CLI args of) a PR URL and command                              |
| `PR Merge main`         | PR merge-main agent — merges main into a PR's head branch                                         |
| `PR Fix failed actions` | PR fix-failed-actions agent — fixes failed CI checks on a PR branch                               |
| `PR Review`             | PR review agent — performs automated code review on a PR                                          |
| `Issue Refiner`         | Issue refiner agent — analyzes GitHub issues and adds refinement questions                        |
| `AGENTS.md update`      | AGENTS.md update agent — reviews codebase and updates AGENTS.md files                             |
| `Web server`            | Web server — Express/Datastar UI with a form per agent; PR forms pick from a dropdown of open PRs |
| `Database migrations`   | Applies all pending database migrations (`src/database/migrate.ts`)                               |

All configurations use `--env-file=$ProjectFileDir$/.env` and run TypeScript compilation before execution.

## Agent Directories

Each agent lives in its own subdirectory under `src/agents/` with a dedicated `AGENTS.md` describing it in detail:

| Agent directory                     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/agents/research/`              | General research/coding agent — runs user prompts in a Docker sandbox, commits changes, opens a PR. See [`src/agents/research/AGENTS.md`](src/agents/research/AGENTS.md).                                                                                                                                                                                                                                                                                                        |
| `src/agents/agents-update/`         | AGENTS.md update agent — reviews the codebase and updates `AGENTS.md` if required. See [`src/agents/agents-update/AGENTS.md`](src/agents/agents-update/AGENTS.md).                                                                                                                                                                                                                                                                                                               |
| `src/agents/pr-agent/`              | PR agent — executes a user-provided command on a PR's head branch, commits and pushes back. See [`src/agents/pr-agent/AGENTS.md`](src/agents/pr-agent/AGENTS.md).                                                                                                                                                                                                                                                                                                                |
| `src/agents/pr-merge-main/`         | PR merge-main agent — merges main into a PR's head branch, resolves conflicts via agent, pushes. See [`src/agents/pr-merge-main/AGENTS.md`](src/agents/pr-merge-main/AGENTS.md).                                                                                                                                                                                                                                                                                                 |
| `src/agents/pr-fix-failed-actions/` | PR fix-failed-actions agent — analyzes failed GitHub Actions logs and fixes the code, commits and pushes. See [`src/agents/pr-fix-failed-actions/AGENTS.md`](src/agents/pr-fix-failed-actions/AGENTS.md).                                                                                                                                                                                                                                                                        |
| `src/agents/pr-review/`             | PR review agent — performs automated code review on a PR, outputs structured review comments. See [`src/agents/pr-review/AGENTS.md`](src/agents/pr-review/AGENTS.md).                                                                                                                                                                                                                                                                                                            |
| `src/agents/issue-refiner/`         | Issue refiner agent — analyzes GitHub issues and adds refinement questions to the issue body. See [`src/agents/issue-refiner/AGENTS.md`](src/agents/issue-refiner/AGENTS.md).                                                                                                                                                                                                                                                                                                    |
| `src/agents/web-server/`            | Express web server (`src/agents/web-server/index.ts`) — [Datastar](https://data-star.dev/docs.md) + Bootstrap 5 page (template in `page.html`, rendered by `page.ts`, Bootstrap CSS served from `/vendor`) with one card/form per agent (research, AGENTS.md update, all PR agents, issue refiner); PR forms use a dropdown of the repo's open PRs refreshed from GitHub every minute (`open-prs.ts`). See [`src/agents/web-server/AGENTS.md`](src/agents/web-server/AGENTS.md). |

## Running Tests

### Unit tests

```bash
npm test
```

This runs `vitest run` and excludes integration test files (`*.int.test.ts`) per `vitest.config.ts`.

### Integration tests

Run on the host with `npm run test:integration`.

**Integration tests are host-only and CANNOT be run in this sandbox.** The integration test file (`src/docker-sandbox-sandbox.int.test.ts`) requires:

- A real Docker sandbox environment with the `sbx` CLI available
- Network access to pull/run sandbox kits
- Host-level privileges

Do not attempt to run `*.int.test.ts` files here. They will fail or hang in the sandbox environment.

### Other scripts

- `npm run build` — compiles TypeScript via `tsc`
- `npm run test:watch` — runs vitest in watch mode
- `npm run format` — formats code using Prettier
- `npm run format:check` — checks code formatting using Prettier (CI)
- `npm run preparecommit` — runs tests, reformats, and compiles TypeScript. **Agents must run this before finishing work.**

## Structured Output Pattern: Two-Agent Approach

When an agent needs to produce structured output (JSON), **always use a two-agent approach**:

1. **Worker Agent** (deep agent) — Does the actual work and outputs natural language analysis/findings. No `responseFormat` / structured output schema.
2. **Extractor Agent** (simple `createAgent`, not `createDeepAgent`) — Takes the worker agent's output and converts it to structured JSON using `toolStrategy(zodSchema)`.

This pattern is used in:

- `src/git.ts` — `generatePrTitleAndDescription()` (extractor) called after PR creation
- `src/agents/pr-review/pr-review.ts` — Review agent outputs analysis, then extractor agent structures it

**Why:**

- Deep agents with `responseFormat` can struggle with complex schemas or lose reasoning quality
- Separation of concerns: worker focuses on analysis, extractor focuses on formatting
- Extractor is lightweight (no sandbox, no tools, no checkpointer needed)
- Easier to debug and iterate on each part independently

**Implementation:**

```typescript
// 1. Worker agent (deep agent) - natural language output
const workerAgent = createDeepAgent({
  model: llm,
  // ... tools, sandbox, checkpointer
  systemPrompt: workerInstructions,
  // NO responseFormat
});

const workerResult = await workerAgent.invoke({ messages: [...] });
const workerOutput = workerResult.messages[workerResult.messages.length - 1].content;

// 2. Extractor agent (simple agent) - structured output
const extractorAgent = createAgent({
  model: llm,
  responseFormat: toolStrategy(zodSchema),
  systemPrompt: extractorInstructions,
});

const { structuredResponse } = await extractorAgent.invoke({
  messages: [{ role: 'user', content: workerOutput }],
});
```

## Observability (LangSmith)

This project uses [LangSmith](https://docs.langchain.com/langsmith/observability) for observability.

### Setup

Set the following environment variables directly (obtain your API key from [smith.langchain.com](https://smith.langchain.com)):

| Variable                                     | Purpose                                             |
| -------------------------------------------- | --------------------------------------------------- |
| `LANGCHAIN_API_KEY` (or `LANGSMITH_API_KEY`) | Your LangSmith API key — required to enable tracing |
| `LANGCHAIN_TRACING_V2`                       | Set to `"true"` to enable tracing                   |
| `LANGCHAIN_PROJECT`                          | Project name (defaults to `ai-factory-ts`)          |

LangSmith tracing is automatically enabled when `LANGCHAIN_API_KEY` (or `LANGSMITH_API_KEY`) is set; no code-level initialization is required.

### Instrumenting agents

**All new agents created in this project must be instrumented with LangSmith.**

Use the `traceAgent` helper from `src/observability.ts` to wrap any agent invocation so it is recorded as a LangSmith trace:

```ts
import { traceAgent } from './observability.ts';

const traced = await traceAgent('myAgentName', async (args) => agent.invoke(args));
await traced(args);
```

See `src/agents/research/index.ts` for examples of instrumenting both `createAgent` (via the centralized `generateCommitInformationWithBranch`/`generateCommitInformationForExistingBranch` utilities from `src/utils/generate-commit-info.ts`) and `createDeepAgent` streams.

**Trace names must be unique per agent/step.** Do not reuse a trace name from another agent (a common mistake is copy-pasting `deepAgentResearch` into a new agent). Use the agent/function name, e.g. `deepAgentResearch`, `deepAgentAgentsUpdate`, `deepAgentPrAgent`, `deepAgentPrMergeMain`, `deepAgentPrFixFailedActions`, `deepAgentPrReview`, `deepAgentIssueRefiner`, `prReviewExtractor`, `issueRefinerExtractor`, `generateCommitInformationWithBranch`, `generateCommitInformationForExistingBranch`.

## State Persistence (PostgreSQL Checkpointers)

All agents use a PostgreSQL-backed LangGraph checkpointer for state persistence across agent runs. This allows agents to resume from checkpoints, support time-travel debugging, and maintain conversation history across sessions.

To enable checkpointer state persistence:

1. Set the `POSTGRES_CONNECTION_STRING` environment variable (defaults to `postgresql://langgraph:langgraph@localhost:5432/langgraph`):

   ```bash
   export POSTGRES_CONNECTION_STRING='postgresql://langgraph:langgraph@localhost:5432/langgraph'
   ```

2. Start a PostgreSQL database (e.g. via `docker-compose up -d` - see `docker-compose.yml`).

3. Each agent creates its own `PostgresSaver` via `createPostgresCheckpointer()` from `src/langgraph-postgres-checkpointer.ts` and passes it to `createDeepAgent` as the `checkpointer` option.

See `src/langgraph-postgres-checkpointer.ts` for full details on the checkpointer helpers.

## Notes

- Entry points are run directly as `.ts` files with Node's built-in type stripping (e.g. `node src/database/migrate.ts`, and the `.run/*.run.xml` configs). Node's strip-only mode does **not** support TypeScript syntax that needs code generation — notably **parameter properties** (`constructor(private readonly pool: Pool) {}`), `enum`, and `namespace`. Use explicit field declarations instead. Run `node <file>.ts` on new entry points to confirm they load. Also note that `rewriteRelativeImportExtensions` + `allowImportingTsExtensions` mean relative imports must include the `.ts` extension.
- All agents require `COMMANDCODE_API_KEY` environment variable (for the shared ChatOpenAI model via `src/llm.ts`) and `GITHUB_TOKEN` (for GitHub API access via Octokit in `src/github.ts`).
- `src/git.test.ts` is a unit test that `npm test` will pick up and run; the only integration test file (`src/docker-sandbox-sandbox.int.test.ts`) is excluded by `vitest.config.ts`.
- **Subagents (`subagents` option of `createDeepAgent`) are the way to keep large tool output out of the main context.** A declarative `SubAgent` gets its own message history; the parent only receives the subagent's last AI message as one `task` ToolMessage. Passing `middleware: [createFilesystemMiddleware({ backend, tools: [...] })]` in the spec _replaces_ that subagent's default filesystem middleware (same middleware name), which is how to give it a read-only tool set. Each subagent also gets its own default `SummarizationMiddleware` — with the shared 100k `maxInputTokens` profile it triggers at 85% (fraction `0.85`) and keeps 10%. The research agent uses this pattern via `createCodeResearcherSubagent(sandbox)` (`src/agents/research/research.ts`) to quarantine `node_modules` exploration; the default `general-purpose` subagent is always present in the `task` tool listing.
- **Empty git diff is not a failure.** `getGitDiff()` throws `Git diff is empty. No changes to commit.` and callers that can legitimately end with no changes should use `getGitDiffOrEmpty()` instead. The research agent uses it: when a run ends with an empty diff (e.g. the request was a question answered in text), `summariseNoChanges()` (trace name `researchNoChangesSummarizer`) turns the agent's last AI message into a report printed by `formatNoChangesReport()` — findings, what went wrong, data still needed from the user, and a ready-to-paste follow-up prompt — and the run returns without creating a branch or PR.
- **The research agent's commit/PR information comes from the working-tree diff.** After the agent finishes, the harness stages everything (`git add -A`) and takes `git diff --cached` (`getGitDiffOrEmpty`), which is the only input to `generateCommitInformationWithBranch` (commit title/message/branch) and, via the pushed branch, to the PR title/description. If the agent commits its own work (or otherwise leaves a clean tree), the diff is empty and the flow produces nothing. `researchInstructions` therefore forbids `git commit`/`git stash`/`git checkout`/`git reset` and calls out revert tasks: a naive `git revert <sha>` creates a commit and leaves an empty diff — use `git revert --no-commit <sha>` (or `git show <sha> | git apply --reverse` / `git apply -R` / a manual edit) and leave the changes uncommitted.
- LangSmith observability is implemented in `src/observability.ts`. The `traceable` function comes from `langsmith/traceable` (the `langsmith` package is a transitive dependency of `@langchain/core`). New agents must be wrapped with `traceAgent`. Set `LANGCHAIN_API_KEY` (or `LANGSMITH_API_KEY`) and `LANGCHAIN_TRACING_V2=true` environment variables directly to enable tracing.
- All agent entry points (`src/agents/research/index.ts`, `src/agents/agents-update/index.ts`, `src/agents/pr-agent/index.ts`, `src/agents/pr-merge-main/index.ts`, `src/agents/pr-fix-failed-actions/index.ts`, `src/agents/pr-review/index.ts`) run `npm ci` (via the shared `installDependencies` helper in `src/utils.ts`) after cloning/pulling the repository to ensure dependencies are installed before the agent runs.
