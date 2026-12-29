# PR Merge Main Agent (`src/agents/pr-merge-main/`)

## Purpose

The **PR Merge Main Agent** (`runPrMergeMain`) merges the base branch (usually `main`) into a pull request's head branch. If merge conflicts occur, it runs a deep agent to resolve them, then commits and pushes the merged result back to the PR's head branch.

## Entry points

- `src/agents/pr-merge-main/index.ts` — CLI entry point. Prompts for (or accepts CLI arg of) a PR URL, then calls `runPrMergeMain`.
- `src/agents/pr-merge-main/pr-merge-main.ts` — core logic exporting `runPrMergeMain(prUrl)`.

## What it does

1. **Parses the PR URL** (e.g. `https://github.com/owner/repo/pull/123`) into owner, repo, and pull number.
2. **Queries the GitHub API** (Octokit, requires `GITHUB_TOKEN`) to fetch the PR's head repository, head branch, head SHA, and base branch.
3. **Creates a Docker sandbox** using `DockerSandboxSandbox.create()` with a sandbox kit from `config.yaml`.
4. **Clones the head repository** into `/home/agent/workspace/code` inside the sandbox.
5. **Checks out the PR's head branch** at the head SHA (with fallback to plain checkout if the initial checkout fails).
6. **Installs dependencies** by running `npm ci` inside the sandbox.
7. **Fetches the base branch** from `origin` and merges it into the head branch using `git merge --no-ff`.
8. **If conflicts occur** (merge exit code non-zero):
   - Checks `git status --porcelain` to detect unmerged paths.
   - **Fetches PR diff and description** from the GitHub API (via `getPrDiff`) to provide as context to the agent.
   - **Creates a deep agent** (`createDeepAgent`) with:
     - LLM: `nvidia/nemotron-3.5-super-vl-120b-a12b` via NVIDIA API (`NVIDIA_API_KEY` env var required).
     - System prompt: `conflictResolutionInstructions` — steers the agent to resolve git merge conflicts by editing files to keep correct changes and staging resolved files with `git add`.
     - Memory: `AGENTS.md` from the target directory.
     - Backend: the Docker sandbox.
   - **Invokes the agent** with a prompt to resolve all merge conflicts in the repository, including PR context (PR URL, head branch, base branch, PR description, and PR diff), streaming updates and logging each chunk. Invocation is wrapped with `traceAgent('deepAgentResearch', ...)` for LangSmith observability.
   - Stages resolved files (`git add -A`).
   - Commits the merge resolution with message `"Merge branch '${baseBranch}' into ${headBranch}"`.
9. **If no conflicts**, logs that the merge completed successfully.
10. **Pushes** the merged result back to the PR's head branch on `origin`.
11. **Updates PR title and description** on GitHub after changes are pushed, generating them from the full PR diff (base..head).
12. **Closes the sandbox** in a `finally` block.

## What it changes

- Merges the base branch (e.g. `main`) into the PR's head branch.
- If conflicts exist, resolves them via the agent by editing conflicting files and staging the resolutions.
- Commits the merge result and pushes directly to the PR's head branch on `origin`.
- Updates PR title and description on GitHub after changes are pushed, generating them from the full PR diff (base..head).
- Requires `NVIDIA_API_KEY` environment variable (LLM, only used when conflicts occur), `GITHUB_TOKEN` (GitHub API access via Octokit), and `POSTGRES_CONNECTION_STRING` (for the PostgreSQL checkpointer).

## Dependencies

- `deepagents` — `createDeepAgent`, `BaseSandbox`
- `@langchain/openai` — `ChatOpenAI`
- `octokit` — GitHub API client for fetching PR details
- `langchain` — `createAgent`, `toolStrategy`
- `zod` — structured output schema
- `enquirer` — interactive CLI prompt (in `index.ts`)
- `src/docker-sandbox-sandbox.ts` — `DockerSandboxSandbox`
- `src/git.ts` — `getPrDiff`, `updatePrDescription`
- `src/utils.ts` — `shQuote`, `installDependencies`
- `src/observability.ts` — `traceAgent`
- `src/config.ts` — `getSandboxKit`, `getSandboxNetworkUrls`
- `src/llm.ts` — `createSharedModel`
- `src/langgraph-postgres-checkpointer.ts` — `createPostgresCheckpointer`
- Environment variables: `NVIDIA_API_KEY`, `GITHUB_TOKEN`, `POSTGRES_CONNECTION_STRING`

## Notes

- The deep agent (conflict resolution) is instrumented with LangSmith via `traceAgent`.
- The `generateCommitInformation` helper is defined in this file but is not used in the current flow (the merge commit uses a fixed message).
- Runs `npm ci` after cloning/pulling the repository to ensure dependencies are installed before the agent runs.
- The entry point (`index.ts`) accepts the PR URL as a CLI argument (`process.argv[2]`) or prompts interactively via Enquirer if not provided.