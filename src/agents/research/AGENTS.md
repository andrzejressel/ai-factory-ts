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
   - System prompt: `researchInstructions` — steers the agent to act as a headless coding agent performing research and gathering information, to delegate `node_modules` exploration to the `code-researcher` subagent, and to **leave its changes uncommitted in the working tree** (see "Commit generation depends on the working-tree diff" below).
   - Memory: `AGENTS.md` from the target directory.
   - Backend: the Docker sandbox.
   - Subagents: `createCodeResearcherSubagent(sandbox)` — a read-only `code-researcher` subagent (see below).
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

## Commit generation depends on the working-tree diff

After the agent finishes, the harness runs `npm run format`, then stages everything with `git add -A` and takes `git diff --cached` (`getGitDiffOrEmpty`). **That diff is the only input to commit generation** — `generateCommitInformationWithBranch` derives the commit title, commit message and branch name from it, and `createPullRequest` derives the PR title/description from the pushed branch diff. If the diff is empty there is nothing to generate, so no branch, commit or PR is produced and the run ends with the no-changes report (the flow fails to produce any output).

Consequences for the agent's instructions (`researchInstructions`):

- The agent must **not** run `git commit`, `git stash`, `git checkout`, `git reset` or anything else that commits, hides or discards its work — the harness commits, so the changes must stay as uncommitted working-tree modifications / untracked files.
- **Revert tasks are the classic trap:** a naive `git revert <sha>` creates its own commit and leaves the working tree clean, so the diff is empty and the flow fails. The prompt therefore tells the agent to keep the revert uncommitted: `git revert --no-commit <sha>` (repeatable), `git show <sha> | git apply --reverse`, `git apply -R`, or a manual edit — and to confirm with `git status` / `git diff` before finishing. If the requested revert would be a no-op (no diff at all), the agent should say so in its final message instead.
- Runs `npm ci` after cloning to ensure dependencies are installed before the agent runs.
- Integration tests (`*.int.test.ts`) are not relevant to this agent; they are host-only.

## `code-researcher` subagent (context quarantine)

`createCodeResearcherSubagent(sandbox)` returns a declarative `SubAgent` spec passed to `createDeepAgent`'s `subagents` option. It exists to keep `node_modules` exploration out of the parent agent's context:

- **Own message history** — the parent only receives the subagent's final answer as a single `task` ToolMessage (it never sees the greps/reads the subagent performed).
- **Read-only tool set** — its own `createFilesystemMiddleware({ backend: sandbox, tools: ['ls', 'read_file', 'glob', 'grep'] })` *replaces* the default filesystem middleware (same middleware name), so it cannot write, edit, delete or `execute`. `execute` is deliberately excluded: filesystem permissions are not enforced on shell commands, so shell access would break the read-only guarantee (the caller can still run `rg` itself when a search needs it).
- **Shared backend** — the same `DockerSandboxSandbox` instance as the parent, so it reads the same cloned repo.
- **Isolated mode** (default) — it only sees the delegated prompt, not the parent conversation.
- Prompt: `codeResearcherInstructions` — answer-only summary (≤ 400 words) with `file:line` citations, or a pointer to the exact `file:line` ranges the caller should read itself; never pastes file contents or raw search output.
- `researchInstructions` instructs the parent to delegate `node_modules` questions to `code-researcher` via the `task` tool. The default `general-purpose` subagent remains available.

Unit tests for the wiring live in `src/agents/research/research.test.ts` (inspect the compiled agent's middleware/tool lists; no LLM calls or sandbox needed).