# PR Agent (`src/agents/pr-agent/`)

## Purpose

The **PR Agent** (`runPrAgent`) executes a user-provided command on a GitHub pull request's head branch. It checks out the PR's head branch inside a Docker sandbox, runs a planning agent (read-only) to generate an execution plan, runs the main deep agent with the command and plan, formats the code, generates commit information, and commits and pushes the changes back to the PR's head branch.

## Entry points

- `src/agents/pr-agent/index.ts` — CLI entry point. Prompts for (or accepts CLI args of) a PR URL and a command, then calls `runPrAgent`.
- `src/agents/pr-agent/pr-agent.ts` — core logic exporting `runPrAgent(prUrl, command)`.

## What it does

1. **Parses the PR URL** (e.g. `https://github.com/owner/repo/pull/123`) into owner, repo, and pull number.
2. **Queries the GitHub API** (Octokit, requires `GITHUB_TOKEN`) to fetch the PR's head repository, head branch, and head SHA.
3. **Creates a Docker sandbox** using `DockerSandboxSandbox.create()` with a sandbox kit from `config.yaml`.
4. **Clones the head repository** into `/home/agent/workspace/code` inside the sandbox.
5. **Checks out the PR's head branch** at the head SHA (with fallback to plain checkout if the initial checkout/pull fails).
6. **Installs dependencies** by running `npm ci` inside the sandbox.
7. **Runs a PLANNING agent (read-only)** (`createDeepAgent` with `planningInstructions`) to explore the codebase and generate a detailed execution plan:
   - The planning agent has read-only access (can only read files, list directories, execute read-only shell commands)
   - It outputs a structured plan including: task understanding, files to examine, proposed changes, implementation steps, and potential risks
   - Wrapped with `traceAgent('deepAgentPlanning', ...)` for LangSmith observability
   - The planning context includes PR URL, head branch, base branch, PR description, PR diff, and the user command
8. **Creates the main deep agent** (`createDeepAgent`) with:
   - LLM: `nvidia/nemotron-3.5-super-vl-120b-a12b` via NVIDIA API (`NVIDIA_API_KEY` env var required).
   - System prompt: `prAgentInstructions` — steers the agent to execute the user-provided command on the PR branch codebase.
   - Memory: `AGENTS.md` from the target directory.
   - Backend: the Docker sandbox.
9. **Invokes the main agent** with the user-provided command, PR context (PR URL, head branch, base branch, PR description, PR diff), and the generated plan, streaming updates and logging each chunk. Invocation is wrapped with `traceAgent('deepAgentResearch', ...)` for LangSmith observability.
10. **Formats the code** by running `npm run format` inside the sandbox.
11. **Computes the git diff** (stages all changes via `git add -A`, then `git diff --cached`).
12. **Generates commit information** (commit title, message) using the centralized `generateCommitInformationForExistingBranch` utility from `src/utils/generate-commit-info.ts`, which uses a structured LLM agent, wrapped with `traceAgent('generateCommitInformation', ...)`. The original user command is appended to the commit message for traceability.
13. **Commits and pushes** the changes back to the PR's head branch (`git add . && git commit && git push origin <headBranch>`).
14. **Updates PR title and description** on GitHub after changes are pushed (via `updatePrDescription`).
15. **Closes the sandbox** in a `finally` block.

## What it changes

- Modifies files in the PR's head branch based on the user-provided command.
- Runs `npm run format` (Prettier) to format all changed files.
- Commits all staged changes and pushes directly to the PR's head branch on `origin`.
- Requires `NVIDIA_API_KEY` environment variable (LLM) and `GITHUB_TOKEN` (GitHub API access via Octokit).

## Dependencies

- `deepagents` — `createDeepAgent`, `BaseSandbox`
- `@langchain/openai` — `ChatOpenAI`
- `octokit` — GitHub API client for fetching PR details
- `langchain` — `createAgent`, `toolStrategy`
- `zod` — structured output schema
- `inquirer` — interactive CLI prompt (in `index.ts`)
- `src/docker-sandbox-sandbox.ts` — `DockerSandboxSandbox`
- `src/git.ts` — `getGitDiff`, `getPrDiff`
- `src/github.ts` — `getFileFromRepo`
- `src/utils.ts` — `shQuote`
- `src/observability.ts` — `traceAgent`
- `src/config.ts` — `getSandboxKit`
- `src/llm.ts` — `createSharedModel`
- Environment variables: `NVIDIA_API_KEY`, `GITHUB_TOKEN`

## Notes

- The agent is instrumented with LangSmith via `traceAgent` for both the deep agent stream and the commit-information generation.
- Runs `npm ci` after cloning/pulling the repository to ensure dependencies are installed before the agent runs.
- The entry point (`index.ts`) accepts the PR URL and command as CLI arguments (`process.argv[2]`, `process.argv[3]`) or prompts interactively via Inquirer if not provided.