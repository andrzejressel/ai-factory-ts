# PR Review Agent (`src/agents/pr-review/`)

## Purpose

The **PR Review Agent** (`runPrReviewAgent`) performs an automated code review of a GitHub pull request. It checks out the PR's head branch inside a Docker sandbox, runs a deep agent to analyze the changes, and outputs a structured list of review comments with file, line number, comment, and severity.

## Entry points

- `src/agents/pr-review/index.ts` — CLI entry point. Prompts for (or accepts CLI arg of) a PR URL, then calls `runPrReviewAgent`.
- `src/agents/pr-review/pr-review.ts` — core logic exporting `runPrReviewAgent(prUrl)` returning `Promise<ReviewComment[]>`.

## What it does

1. **Parses the PR URL** (e.g. `https://github.com/owner/repo/pull/123`) into owner, repo, and pull number.
2. **Queries the GitHub API** (Octokit, requires `GITHUB_TOKEN`) to fetch the PR's head repository, head branch, and head SHA.
3. **Creates a Docker sandbox** using `DockerSandboxSandbox.create()` with a sandbox kit from `config.yaml`.
4. **Clones the head repository** into `/home/agent/workspace/code` inside the sandbox.
5. **Checks out the PR's head branch** at the head SHA (with fallback to plain checkout if the initial checkout/pull fails).
6. **Installs dependencies** by running `npm ci` inside the sandbox.
7. **Creates a deep agent** (`createDeepAgent`) with:
   - LLM: `nvidia/nemotron-3.5-super-vl-120b-a12b` via NVIDIA API (`NVIDIA_API_KEY` env var required).
   - System prompt: `prReviewInstructions` — steers the agent to perform a thorough code review and output structured JSON.
   - Memory: `AGENTS.md` from the target directory.
   - Backend: the Docker sandbox.
8. **Fetches PR diff and description** from the GitHub API (via `getPrDiff`) to provide as context to the agent.
9. **Invokes the agent** with the PR context (PR URL, head branch, base branch, PR description, and PR diff), streaming updates and logging each chunk. Invocation is wrapped with `traceAgent('deepAgentPrReview', ...)` for LangSmith observability.
10. **Extracts the structured review** from the agent's final message (expected to be a JSON array of review comments).
11. **Validates and prints** the structured review to console.
12. **Closes the sandbox** in a `finally` block.

## Output

Returns a `Promise<ReviewComment[]>` where each `ReviewComment` has:

```typescript
interface ReviewComment {
  file: string;           // Relative path from repository root
  line: number;           // Line number where the issue occurs
  comment: string;        // Detailed explanation and suggested fix
  severity: 'low' | 'medium' | 'high' | 'critical';
}
```

The review is also printed to console as formatted JSON.

## What it changes

- **Does not modify any files** — this is a read-only review agent.
- Only reads the codebase and PR diff to produce review comments.

## Dependencies

- `deepagents` — `createDeepAgent`, `BaseSandbox`
- `@langchain/openai` — `ChatOpenAI`
- `octokit` — GitHub API client for fetching PR details
- `langchain` — `createAgent`, `toolStrategy`
- `zod` — structured output schema
- `inquirer` — interactive CLI prompt (in `index.ts`)
- `src/docker-sandbox-sandbox.ts` — `DockerSandboxSandbox`
- `src/git.ts` — `getGitDiff`, `getPrDiff`
- `src/utils.ts` — `shQuote`, `formatCode`, `installDependencies`
- `src/observability.ts` — `traceAgent`
- `src/config.ts` — `getSandboxKit`, `getSandboxNetworkUrls`
- `src/llm.ts` — `createSharedModel`
- `src/langgraph-postgres-checkpointer.ts` — `createPostgresCheckpointer`
- Environment variables: `NVIDIA_API_KEY`, `GITHUB_TOKEN`, `POSTGRES_CONNECTION_STRING` (optional)

## Notes

- The agent is instrumented with LangSmith via `traceAgent` for the deep agent stream.
- Runs `npm ci` after cloning/pulling the repository to ensure dependencies are installed before the agent runs.
- The entry point (`index.ts`) accepts the PR URL as a CLI argument (`process.argv[2]`) or prompts interactively via Inquirer if not provided.
- The agent uses a two-step approach: the deep agent generates review findings in natural language with JSON in the final message, then the output is parsed and validated.
- All new agents must be instrumented with LangSmith (see `src/observability.ts`).