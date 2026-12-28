# AGENTS.md

## Project Overview

This is a TypeScript project (`ai-factory-ts`) that provides a Docker-based sandbox implementation for running agent code. It uses:

- **deepagents** / **langchain** for agent orchestration (accessed through the `src/langchain/` abstraction layer — entry points do not import LangChain directly)
- **vitest** for testing
- **TypeScript** (ES modules)

## Key Files

| File                                     | Purpose                                                                                                           |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                           | Entry point — creates a Docker sandbox, runs an agent on user input, commits changes, creates a PR                |
| `src/index-agents-update.ts`             | Entry point — runs the agent with a fixed prompt to review the codebase and update AGENTS.md if required          |
| `src/pr-agent.ts`                        | `runPrAgent()` — takes a PR URL and command, checks out the PR's head branch, runs the agent, commits & pushes    |
| `src/pr-main.ts`                         | Entry point for the PR-based agent — prompts for (or accepts CLI args of) a PR URL and command, runs `runPrAgent` |
| `src/pr-merge-main.ts`                   | `runPrMergeMain()` — takes a PR URL, merges main into the PR's head branch, resolves conflicts via agent, pushes  |
| `src/index-pr-merge-main.ts`             | Entry point — prompts for a PR URL, runs `runPrMergeMain` to merge main into the PR branch                        |
| `src/langchain/`                         | LangChain abstraction layer — hides LangChain behind project-owned interfaces                                     |
| `src/langchain/interfaces.ts`            | Project-owned interfaces (`AgentServices`, `DeepAgentFactory`, `StructuredAgentFactory`, etc.)                    |
| `src/langchain/implementation.ts`        | LangChain-backed implementation (`ChatOpenAI`, `createAgent`, `createDeepAgent`, etc.) — single import point      |
| `src/langchain/commit-information.ts`    | Reusable `generateCommitInformation()` consolidating previously duplicated logic across entry points              |
| `src/langchain/index.ts`                 | Public barrel export for the abstraction layer                                                                    |
| `src/docker-sandbox-sandbox.ts`          | `DockerSandboxSandbox` class extending `BaseSandbox` — runs commands via the `sbx` CLI                            |
| `src/utils.ts`                           | Small helpers (chunk sizes, shell quoting)                                                                        |
| `src/git.ts`                             | `getGitDiff()` helper — stages all changes and returns the staged git diff                                        |
| `src/git.test.ts`                        | Unit tests for `getGitDiff`                                                                                       |
| `src/docker-sandbox-sandbox.int.test.ts` | Integration tests using `@langchain/sandbox-standard-tests`                                                       |
| `vitest.config.ts`                       | Vitest config — excludes `*.int.test.ts` from default runs                                                        |
| `package.json`                           | Scripts and dependencies                                                                                          |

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

## LangChain Abstraction Layer

LangChain usage is encapsulated behind project-owned interfaces in `src/langchain/`. This allows swapping or mocking the underlying LangChain implementation without touching call sites.

### Architecture

| Layer          | File                              | Responsibility                                                                        |
| -------------- | --------------------------------- | ------------------------------------------------------------------------------------- |
| Interfaces     | `src/langchain/interfaces.ts`     | Project-owned interfaces — no LangChain types leak to consumers                       |
| Implementation | `src/langchain/implementation.ts` | Single place importing `ChatOpenAI`, `createAgent`, `toolStrategy`, `createDeepAgent` |
| Public API     | `src/langchain/index.ts`          | Barrel export — consumers import from here                                            |

### Interfaces

- `LanguageModelFactory` — creates chat language models (`createChatModel`)
- `StructuredAgentFactory` — creates agents returning structured output (`createStructuredAgent`)
- `DeepAgentFactory` — creates streaming deep agents (`createDeepAgent`)
- `AgentServices` — high-level facade combining all three factories

### Usage

Entry points construct `LangChainAgentServices` once and pass it to workflows:

```ts
import { LangChainAgentServices } from './langchain/index.ts';

const services = new LangChainAgentServices(sandbox);

// Structured output agent
const agent = services.structuredAgentFactory.createStructuredAgent(schema, systemPrompt);
const result = await agent({ messages: [...] });

// Streaming deep agent
const deepAgent = services.deepAgentFactory.createDeepAgent(systemPrompt, memoryPaths);
const stream = await deepAgent.stream({ messages: [...] });
for await (const chunk of stream) { ... }
```

### Rule

**No file outside `src/langchain/` may import LangChain directly.** All LangChain imports (`@langchain/openai`, `langchain`, `deepagents`, `@langchain/core`) live exclusively in `src/langchain/implementation.ts`.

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

See `src/index.ts` for examples of instrumenting both `createAgent` (via `generateCommitInformation`) and `createDeepAgent` streams.

## Notes

- `src/index.ts` requires an `NVIDIA_API_KEY` environment variable to run the agent (it is not needed for tests).
- `src/git.test.ts` is a unit test that `npm test` will pick up and run; the only integration test file (`src/docker-sandbox-sandbox.int.test.ts`) is excluded by `vitest.config.ts`.
- LangSmith observability is implemented in `src/observability.ts`. The `traceable` function comes from `langsmith/traceable` (the `langsmith` package is a transitive dependency of `@langchain/core`). New agents must be wrapped with `traceAgent`. Set `LANGCHAIN_API_KEY` (or `LANGSMITH_API_KEY`) and `LANGCHAIN_TRACING_V2=true` environment variables directly to enable tracing.
- All agent entry points (`src/index.ts`, `src/pr-agent.ts`, `src/pr-merge-main.ts`) run `npm ci` after cloning/pulling the repository to ensure dependencies are installed before the agent runs.
