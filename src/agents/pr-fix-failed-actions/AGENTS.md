# PR Fix Failed Actions Agent (`src/agents/pr-fix-failed-actions/`)

## Purpose

The **PR Fix Failed Actions Agent** (`runPrFixFailedActions`) analyzes failed GitHub Actions workflow runs on a pull request, downloads the failed job logs, and runs a deep agent to fix the code so the checks pass. It commits and pushes the fixes back to the PR's head branch.

## Entry points

- `src/agents/pr-fix-failed-actions/index.ts` — CLI entry point. Prompts for (or accepts CLI arg of) a PR URL, then calls `runPrFixFailedActions`.
- `src/agents/pr-fix-failed-actions/pr-fix-failed-actions.ts` — core logic exporting `runPrFixFailedActions(prUrl)`.

## What it does

1. **Parses the PR URL** (e.g. `https://github.com/owner/repo/pull/123`) into owner, repo, and pull number.
2. **Queries the GitHub API** (Octokit, requires `GITHUB_TOKEN`) to fetch the PR's head repository, head branch, and head SHA.
3. **Fetches failed workflow runs** for the PR's head commit SHA (`listWorkflowRunsForRepo` filtered by `head_sha`, looking for runs with `status === 'completed' && conclusion === 'failure'`).
4. **If no failed runs found**, logs that there is nothing to fix and exits early.
5. **For each failed run**, fetches failed jobs (`listJobsForWorkflowRun`, filtering for `conclusion === 'failure' || conclusion === 'cancelled'`) and downloads their logs (`downloadJobLogsForWorkflowRun`).
6. **If no failed job logs retrieved**, logs that there is nothing to fix and exits early.
7. **Builds a command string** for the agent from the collected failed job logs, including the PR number, head branch, head SHA, and each job's name, workflow name, run number, and log content.
8. **Fetches PR diff and description** from the GitHub API (via `getPrDiff`) to provide as context to the agent.
9. **Creates a Docker sandbox** using `DockerSandboxSandbox.create()` with a sandbox kit from `config.yaml`.
10. **Clones the head repository** into `/home/agent/workspace/code` inside the sandbox.
11. **Checks out the PR's head branch** at the head SHA (with fallback to plain checkout if the initial checkout/pull fails).
12. **Installs dependencies** by running `npm ci` inside the sandbox.
13. **Creates a deep agent** (`createDeepAgent`) with:
    - LLM: `nvidia/nemotron-3.5-super-vl-120b-a12b` via NVIDIA API (`NVIDIA_API_KEY` env var required).
    - System prompt: `fixFailedActionsInstructions` — steers the agent to analyze failed CI logs and fix the code so the checks pass.
    - Memory: `AGENTS.md` from the target directory.
    - Backend: the Docker sandbox.
14. **Invokes the agent** with the built command (failed logs) plus PR context (PR URL, head branch, base branch, PR description, and PR diff), streaming updates and logging each chunk. Invocation is wrapped with `traceAgent('deepAgentResearch', ...)` for LangSmith observability.
15. **Formats the code** by running `npm run format` inside the sandbox.
16. **Computes the git diff** (stages all changes via `git add -A`, then `git diff --cached`).
17. **Generates commit information** (commit title, message) using a structured LLM agent, wrapped with `traceAgent('generateCommitInformation', ...)`.
18. **Commits and pushes** the changes back to the PR's head branch (`git add . && git commit && git push origin <headBranch>`).
19. **Updates PR title and description** on GitHub after changes are pushed, generating them from the full PR diff (base..head).
20. **Closes the sandbox** in a `finally` block.

## What it changes

- Modifies files in the PR's head branch to fix failures identified in the GitHub Actions logs.
- Runs `npm run format` (Prettier) to format all changed files.
- Commits all staged changes and pushes directly to the PR's head branch on `origin`.
- Requires `NVIDIA_API_KEY` environment variable (LLM), `GITHUB_TOKEN` (GitHub API access via Octokit for fetching PR details, workflow runs, jobs, and logs), and `POSTGRES_CONNECTION_STRING` (for the PostgreSQL checkpointer).

## Dependencies

- `deepagents` — `createDeepAgent`, `BaseSandbox`
- `@langchain/openai` — `ChatOpenAI`
- `octokit` — GitHub API client for fetching PR details, workflow runs, jobs, and logs
- `langchain` — `createAgent`, `toolStrategy`
- `zod` — structured output schema
- `enquirer` — interactive CLI prompt (in `index.ts`)
- `src/docker-sandbox-sandbox.ts` — `DockerSandboxSandbox`
- `src/git.ts` — `getGitDiff`, `getPrDiff`, `updatePrDescription`
- `src/utils.ts` — `shQuote`, `formatCode`, `installDependencies`
- `src/observability.ts` — `traceAgent`
- `src/config.ts` — `getSandboxKit`, `getSandboxNetworkUrls`
- `src/llm.ts` — `createSharedModel`
- `src/langgraph-postgres-checkpointer.ts` — `createPostgresCheckpointer`
- Environment variables: `NVIDIA_API_KEY`, `GITHUB_TOKEN`, `POSTGRES_CONNECTION_STRING`

## Notes

- The agent is instrumented with LangSmith via `traceAgent` for both the deep agent stream and the commit-information generation.
- Helper functions `getFailedWorkflowRuns`, `getFailedJobsForRun`, and `downloadJobLogs` encapsulate GitHub API interactions.
- Runs `npm ci` after cloning/pulling the repository to ensure dependencies are installed before the agent runs.
- The entry point (`index.ts`) accepts the PR URL as a CLI argument (`process.argv[2]`) or prompts interactively via Enquirer if not provided.