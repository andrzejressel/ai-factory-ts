# Meta Agent (`src/agents/meta-agent/`)

## Purpose

The **Meta Agent** is a routing agent. It takes a single natural-language prompt and
decides **which agent of this project should handle it** and **with which arguments**,
then runs that agent. It is exposed in the web UI as the "Meta agent" form
(`POST /meta-agent`), which displays the selection to the user before the chosen agent
starts.

## Files

| File                | Purpose                                                                   |
| ------------------- | ------------------------------------------------------------------------- |
| `meta-agent.ts`     | Agent registry, LLM selector, argument validation, selection formatting    |
| `meta-agent.test.ts`| Unit tests (no LLM calls, no sandbox)                                     |

## Agent registry

`AGENT_DEFINITIONS` (`AgentDefinition[]`) is the single source of truth for what the
meta agent can route to. Each entry declares:

| Field         | Meaning                                                                  |
| ------------- | ------------------------------------------------------------------------ |
| `name`        | Agent id, one of `AGENT_NAMES` (`research`, `agents-update`, `pr-agent`, `pr-merge-main`, `pr-fix-failed-actions`, `pr-review`, `issue-refiner`) |
| `title`       | Human-readable name shown in the UI and logs, e.g. `PR review agent`      |
| `description` | What the agent does — injected into the selector system prompt            |
| `arguments`   | The arguments the agent accepts (`name`, `description`, `required`, optional `format` + `pattern`) |
| `run`         | `(args) => Promise<unknown>` — calls the agent's `run*` function          |

Supported argument names (`AGENT_ARGUMENT_NAMES`): `prompt`, `prUrl`, `command`, `issueUrl`.
PR agents take `prUrl` (`pr-agent` also takes `command`), `issue-refiner` takes `issueUrl`,
`research` takes `prompt`, `agents-update` takes none.

`getAgentDefinition(name)` looks up a definition and throws for unknown names.

## How selection works

1. `selectAgent(userPrompt)` builds a selector system prompt from `AGENT_DEFINITIONS`
   (`buildSelectorInstructions()`), creates a lightweight `createAgent` with
   `responseFormat: toolStrategy(selectionSchema)` and invokes it (LangSmith trace name
   `metaAgentSelector`).
2. `selectionSchema` is a flat object: `agent` (enum of `AGENT_NAMES`) plus one optional
   string per argument (`prompt`, `prUrl`, `command`, `issueUrl`). Flat is intentional —
   nested/union schemas are hard for the model to fill reliably.
3. `parseAgentSelection(raw)` validates the raw output: looks up the agent, keeps **only**
   that agent's declared arguments, requires the required ones (throwing a message telling
   the user which argument/format is missing) and checks URL patterns
   (`PR_URL_PATTERN`, `ISSUE_URL_PATTERN`). The result is an `AgentSelection`
   (`agent`, `title`, `arguments`).
4. `runSelectedAgent(selection)` calls the matching `run` function with the validated
   arguments.

## Web UI

The web server (`src/agents/web-server/index.ts`) exposes the meta agent at
`POST /meta-agent` with a single textarea signal `metaAgentPrompt`. The route `await`s
`selectAgent(prompt)` and replies with a Datastar fragment rendered by
`renderAgentSelectionHtml(selection)` — it shows **which agent was selected and with which
arguments** (escaped, single line) — followed by the "started" line, then runs the selected
agent in the background. Selection errors are shown in the same `#meta-agent-status`
container and no agent is started.

`formatAgentSelection(selection)` is the plain-text equivalent for the console/CLI.

## Dependencies

- `langchain` — `createAgent`, `toolStrategy`
- `zod` — `selectionSchema`
- `../../llm.ts` — `createSharedModel`
- `../../observability.ts` — `traceAgent` (trace name `metaAgentSelector`)
- `../web-server/html.ts` — `escapeHtml` (for `renderAgentSelectionHtml`)
- The `run*` functions of every routed agent:
  `../research/research.ts`, `../agents-update/agents-update.ts`,
  `../pr-agent/pr-agent.ts`, `../pr-merge-main/pr-merge-main.ts`,
  `../pr-fix-failed-actions/pr-fix-failed-actions.ts`,
  `../pr-review/pr-review.ts`, `../issue-refiner/issue-refiner.ts`
- Environment variables: `COMMANDCODE_API_KEY` (selector LLM), plus whatever the selected
  agent needs (`GITHUB_TOKEN`, `POSTGRES_CONNECTION_STRING`, …)

## Notes

- The meta agent itself runs no sandbox and modifies no files — it only decides and
  delegates.
- The selector does not invent URLs: if a required URL is missing from the prompt, the
  argument is left empty and `parseAgentSelection` rejects the request with a message
  naming the missing argument and its expected format.
- When adding a new agent to the project, add an entry to `AGENT_DEFINITIONS` (and the
  corresponding `name` to `AGENT_NAMES`) so the meta agent can route to it, and update
  `meta-agent.test.ts` if needed.
- Follow the root `AGENTS.md` conventions.
