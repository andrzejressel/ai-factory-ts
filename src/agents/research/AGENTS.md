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
5. **Creates a deep agent** (`createDeepAgent` from `deepagents`) with:
   - LLM: `deepseek/deepseek-v4.1-flash` via CommandCode API (`COMMANDCODE_API_KEY` env var required).
   - System prompt: `researchInstructions` — steers the agent to act as a headless coding agent performing research and gathering information.
   - Memory: `AGENTS.md` from the target directory.
   - Backend: the Docker sandbox.
6. **Invokes the agent** with the user-provided message, streaming updates and logging each chunk. Invocation is wrapped with `traceAgent('deepAgentResearch', ...)` for LangSmith observability.
7. **Formats the code** by running `npm run format` inside the sandbox.
8. **Computes the git diff** (stages all changes via `git add -A`, then `git diff --cached`) using `getGitDiffOrEmpty`. If the diff is empty (typical when the request was a question and the agent answered in text), the run **does not fail**: the agent's last AI message is captured from the stream (`extractAiMessageTextFromChunk`), a summariser agent (`summariseNoChanges`, trace `researchNoChangesSummarizer`) turns it into a structured report, and `formatNoChangesReport` prints the findings, what went wrong, the data still needed from the user, and a ready-to-paste follow-up prompt. The workflow then returns without creating a branch or PR.
9. **Generates commit information** (commit title, message, branch name) using the centralized `generateCommitInformationWithBranch` utility from `src/utils/generate-commit-info.ts`, which uses a structured LLM agent (`createAgent` with `toolStrategy` + zod schema), wrapped with `traceAgent('generateCommitInformationWithBranch', ...)`. Refuses to commit directly to `main` or `master` — this validation is now part of the utility's contract; callers do not need to check. The original user prompt is passed in and appended to the commit message under an `## Original Prompt` section (via `appendOriginalPrompt`), so the commit records the request that produced it.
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
- `inquirer` — interactive CLI prompt (editor prompt)
- `src/docker-sandbox-sandbox.ts` — `DockerSandboxSandbox`
- `src/git.ts` — `getGitDiffOrEmpty`
- `src/github.ts` — `getFileFromRepo`
- `src/utils.ts` — `shQuote`
- `src/utils/no-changes-report.ts` — `extractAiMessageTextFromChunk`, `summariseNoChanges`, `formatNoChangesReport`
- `src/observability.ts` — `traceAgent`
- `src/config.ts` — `getSandboxKit`
- `src/llm.ts` — `createSharedModel`
- Environment variables: `COMMANDCODE_API_KEY`, `GITHUB_TOKEN`

## Notes

- The agent is instrumented with LangSmith via `traceAgent` for the deep agent stream, the commit-information generation, and the no-changes summariser (`researchNoChangesSummarizer`).
- An empty git diff is not an error: the workflow prints a structured report of the agent's findings, what went wrong, the data needed from the user and a follow-up prompt, then returns without creating a branch or PR.
- Runs `npm ci` after cloning to ensure dependencies are installed before the agent runs.
- Integration tests (`*.int.test.ts`) are not relevant to this agent; they are host-only.