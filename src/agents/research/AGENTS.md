# Research Agent (`src/agents/research/`)

## Purpose

The **Research Agent** is a general-purpose headless coding agent that runs inside a Docker sandbox (`sbx` CLI). It accepts an arbitrary user prompt, performs research and code modifications in the sandboxed repository, formats the changes, generates commit information via an LLM, commits and pushes the changes to a new branch, and opens a pull request on GitHub.

## Entry point

- `src/agents/research/index.ts` — main entry point.

## What it does

1. **Prompts the user** for a natural-language message/task description (multiline input via Inquirer editor prompt).
2. **Creates a Docker sandbox** using `DockerSandboxSandbox.create()` with a sandbox kit loaded from `config.yaml`.
3. **Clones the repository** (`https://github.com/andrzejressel/ai-factory-ts.git`) into `/home/agent/workspace/code` inside the sandbox.
4. **Installs dependencies** by running `npm ci` inside the sandbox.
5. **Runs a PLANNING agent (read-only)** (`createDeepAgent` with `planningInstructions`) to explore the codebase and generate a detailed execution plan:
   - The planning agent has read-only access (can only read files, list directories, execute read-only shell commands)
   - It outputs a structured plan including: task understanding, files to examine, proposed changes, implementation steps, and potential risks
   - Wrapped with `traceAgent('deepAgentPlanning', ...)` for LangSmith observability
6. **Creates the main deep agent** (`createDeepAgent` from `deepagents`) with:
   - LLM: `nvidia/nemotron-3.5-super-vl-120b-a12b` via NVIDIA API (`NVIDIA_API_KEY` env var required).
   - System prompt: `researchInstructions` — steers the agent to act as a headless coding agent performing research and gathering information.
   - Memory: `AGENTS.md` from the target directory.
   - Backend: the Docker sandbox.
7. **Invokes the main agent** with the user-provided message plus the generated plan as context, streaming updates and logging each chunk. Invocation is wrapped with `traceAgent('deepAgentResearch', ...)` for LangSmith observability.
8. **Formats the code** by running `npm run format` inside the sandbox.
9. **Computes the git diff** (stages all changes via `git add -A`, then `git diff --cached`).
10. **Generates commit information** (commit title, message, branch name) using the centralized `generateCommitInformationWithBranch` utility from `src/utils/generate-commit-info.ts`, which uses a structured LLM agent (`createAgent` with `toolStrategy` + zod schema), wrapped with `traceAgent('generateCommitInformation', ...)`. Refuses to commit directly to `main` or `master` — this validation is now part of the utility's contract; callers do not need to check.
11. **Commits and pushes** the changes to a new branch on the remote.
12. **Creates a pull request** on GitHub (`andrzejressel/ai-factory-ts`) whose body includes the original user prompt and the generated commit message.
13. **Closes the sandbox** in a `finally` block.

## What it changes

- Clones the repository into the sandbox and modifies files based on the user's natural-language task.
- Runs `npm run format` (Prettier) to format all changed files.
- Commits all staged changes to a new branch and pushes to `origin`.
- Opens a GitHub pull request from the new branch against `main`.
- Requires `NVIDIA_API_KEY` environment variable (LLM) and `GITHUB_TOKEN` (for creating the PR via Octokit).

## Dependencies

- `deepagents` — `createDeepAgent`, `BaseSandbox`
- `@langchain/openai` — `ChatOpenAI`
- `octokit` — GitHub API client for PR creation
- `langchain` — `createAgent`, `toolStrategy`
- `zod` — structured output schema
- `inquirer` — interactive CLI prompt (editor prompt)
- `src/docker-sandbox-sandbox.ts` — `DockerSandboxSandbox`
- `src/git.ts` — `getGitDiff`
- `src/github.ts` — `getFileFromRepo`
- `src/utils.ts` — `shQuote`
- `src/observability.ts` — `traceAgent`
- `src/config.ts` — `getSandboxKit`
- `src/llm.ts` — `createSharedModel`
- Environment variables: `NVIDIA_API_KEY`, `GITHUB_TOKEN`

## Notes

- The agent is instrumented with LangSmith via `traceAgent` for both the deep agent stream and the commit-information generation.
- Runs `npm ci` after cloning to ensure dependencies are installed before the agent runs.
- Integration tests (`*.int.test.ts`) are not relevant to this agent; they are host-only.