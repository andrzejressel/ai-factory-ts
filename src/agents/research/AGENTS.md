# Research Agent (`src/agents/research/`)

## Purpose

The **Research Agent** is a general-purpose headless coding agent that runs inside a Docker sandbox (`sbx` CLI). It accepts an arbitrary user prompt, performs research and code modifications in the sandboxed repository, formats the changes, generates commit information via an LLM, commits and pushes the changes to a new branch, and opens a pull request on GitHub.

## Entry point

- `src/agents/research/research.ts` — exports `runResearchAgent(userMessage)`. It is invoked from the web server (`src/agents/web-server/index.ts`), which is the only entry point of the project.

## What it does

1. **Receives the user's message/task description** from the web server form (multiline prompt).
2. **Creates a Docker sandbox** using `DockerSandboxSandbox.create()` with a sandbox kit loaded from `config.yaml`.
3. **Clones the repository** (`https://github.com/andrzejressel/ai-factory-ts.git`) into `/home/agent/workspace/code` inside the sandbox.
4. **Installs dependencies** by running `npm ci` inside the sandbox.
5. **Creates a deep agent** (`createDeepAgent` from `deepagents`) with:
   - LLM: `deepseek/deepseek-v4.1-flash` via CommandCode API (`COMMANDCODE_API_KEY` env var required).
   - System prompt: `researchInstructions` — steers the agent to act as a headless coding agent performing research and gathering information.
   - Memory: `AGENTS.md` from the target directory.
   - Backend: the Docker sandbox.
6. **Invokes the agent** with the user-provided message, streaming updates and logging each chunk. Invocation is wrapped with `traceAgent('deepAgentResearch', ...)` for LangSmith observability.
7. **Formats the code** by running `npm run format` inside the sandbox.
8. **Computes the git diff** (stages all changes via `git add -A`, then `git diff --cached`).
9. **Generates commit information** (commit title, message, branch name) using the centralized `generateCommitInformationWithBranch` utility from `src/utils/generate-commit-info.ts`, which uses a structured LLM agent (`createAgent` with `toolStrategy` + zod schema), wrapped with `traceAgent('generateCommitInformation', ...)`. Refuses to commit directly to `main` or `master` — this validation is now part of the utility's contract; callers do not need to check. The original user prompt is passed in and appended to the commit message under an `## Original Prompt` section (via `appendOriginalPrompt`), so the commit records the request that produced it.
10. **Commits and pushes** the changes to a new branch on the remote.
11. **Creates a pull request** on GitHub (`andrzejressel/ai-factory-ts`) whose title and body are generated from the full PR diff (base..head).
12. **Closes the sandbox** in a `finally` block.

## What it changes

- Clones the repository into the sandbox and modifies files based on the user's natural-language task.
- Runs `npm run format` (Prettier) to format all changed files.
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
- `src/utils.ts` — `shQuote`
- `src/observability.ts` — `traceAgent`
- `src/config.ts` — `getSandboxKit`
- `src/llm.ts` — `createSharedModel`
- Environment variables: `COMMANDCODE_API_KEY`, `GITHUB_TOKEN`

## Notes

- The agent is instrumented with LangSmith via `traceAgent` for both the deep agent stream and the commit-information generation.
- Runs `npm ci` after cloning to ensure dependencies are installed before the agent runs.
- Integration tests (`*.int.test.ts`) are not relevant to this agent; they are host-only.