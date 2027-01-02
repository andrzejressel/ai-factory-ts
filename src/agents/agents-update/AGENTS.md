# AGENTS.md Update Agent (`src/agents/agents-update/`)

## Purpose

The **AGENTS.md Update Agent** is a headless coding agent that reviews the codebase and ensures `AGENTS.md` stays up to date. It runs inside a Docker sandbox, explores the repository structure, reads key source files, compares them against all `AGENTS.md` files (root and nested under `src/agents/*/`), and updates them if discrepancies are found. It then commits and pushes the change to a new branch and opens a pull request.

## Entry point

- `src/agents/agents-update/agents-update.ts` — exports `runAgentsUpdateAgent()`. It is invoked from the web server (`src/agents/web-server/index.ts`), which is the only entry point of the project.

## What it does

1. **Logs** that the AGENTS.md Update Agent is starting with its fixed prompt.
2. **Creates a Docker sandbox** using `DockerSandboxSandbox.create()` with a sandbox kit from `config.yaml`.
3. **Clones the repository** (`https://github.com/andrzejressel/ai-factory-ts.git`) into `/home/agent/workspace/code` inside the sandbox.
4. **Creates a deep agent** (`createDeepAgent`) with:
   - LLM: `deepseek/deepseek-v4.1-flash` via CommandCode API (`COMMANDCODE_API_KEY` env var required).
   - System prompt: `researchInstructions` — steers the agent as a headless coding agent in a sandboxed environment.
   - Memory: `AGENTS.md` from the root and nested `AGENTS.md` files under `src/agents/*/`.
   - Backend: the Docker sandbox.
5. **Invokes the agent** with a fixed prompt (`agentsUpdatePrompt`) that instructs it to:
   - Read the current root `AGENTS.md`.
   - Find and read all nested `AGENTS.md` files under `src/agents/*/`.
   - Explore the codebase structure (`src/` directory and other relevant files).
   - Read key source files (`src/docker-sandbox-sandbox.ts`, `src/git.ts`, `src/github.ts`, `src/utils.ts`, `src/config.ts`, `src/llm.ts`, `src/langgraph-postgres-checkpointer.ts`, `package.json`, `tsconfig.json`, `vitest.config.ts`, `vitest.integration.config.ts`).
   - Compare each `AGENTS.md` against the actual state of the codebase (key file descriptions, test instructions, new files/scripts/dependencies, stale notes).
   - Update any `AGENTS.md` if out of date; make no changes if already accurate.
   - Only modify `AGENTS.md` files — do not change any other files.
   Invocation is wrapped with `traceAgent('deepAgentAgentsUpdate', ...)` for LangSmith observability.
6. **Computes the git diff** (stages all changes via `git add -A`, then `git diff --cached`).
7. **If no changes detected**, logs that `AGENTS.md` is already up to date and exits without committing.
8. **Generates commit information** (commit title, message, branch name) using the centralized `generateCommitInformationWithBranch` utility from `src/utils/generate-commit-info.ts`, which uses a structured LLM agent, wrapped with `traceAgent('generateCommitInformationWithBranch', ...)`. Refuses to commit directly to `main` or `master` — this validation is now part of the utility's contract; callers do not need to check.
9. **Commits and pushes** the changes to a new branch on the remote.
10. **Creates a pull request** on GitHub (`andrzejressel/ai-factory-ts`) whose body notes that the PR was created to update `AGENTS.md` and includes the fixed update prompt.
11. **Closes the sandbox** in a `finally` block.

## What it changes

- Modifies `AGENTS.md` files (root at repository root and nested under `src/agents/*/`) to reflect the current state of the codebase.
- Commits all staged changes to a new branch and pushes to `origin`.
- Opens a GitHub pull request from the new branch against `main`.
- Requires `COMMANDCODE_API_KEY` environment variable (LLM) and `GITHUB_TOKEN` (for creating the PR via Octokit).

## Dependencies

- `deepagents` — `createDeepAgent`, `BaseSandbox`
- `@langchain/openai` — `ChatOpenAI`
- `octokit` — GitHub API client for PR creation
- `langchain` — `createAgent`, `toolStrategy`
- `zod` — structured output schema
- `src/docker-sandbox-sandbox.ts` — `DockerSandboxSandbox`
- `src/git.ts` — `getGitDiff`
- `src/github.ts` — `getFileFromRepo`
- `src/utils.ts` — `shQuote`, `formatCode`, `installDependencies`
- `src/observability.ts` — `traceAgent`
- `src/config.ts` — `getSandboxKit`
- `src/llm.ts` — `createSharedModel`
- Environment variables: `COMMANDCODE_API_KEY`, `GITHUB_TOKEN`

## Notes

- The agent is instrumented with LangSmith via `traceAgent` for both the deep agent stream and the commit-information generation.
- The prompt is fixed (not user-provided); it always reviews the codebase and updates `AGENTS.md` if required.
- Runs `npm ci` after cloning to ensure dependencies are installed before the agent runs.