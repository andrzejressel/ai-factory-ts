# Issue Refiner Agent

## Overview

The Issue Refiner agent analyzes GitHub issues and adds clarification questions to help refine the ticket. It reads the issue, examines the codebase for context, identifies missing information or ambiguities, and adds a "Questions for Refinement" section to the issue body. The issue author can then answer the questions and rerun the agent for further refinement.

## Entry Point

- **File:** `src/agents/issue-refiner/index.ts`
- **Function:** `main()` (CLI)
- **Core Logic:** `src/agents/issue-refiner/issue-refiner.ts` → `runIssueRefinerAgent(issueUrl: string)`

## Usage

### CLI

```bash
# Run with issue URL as argument
npx ts-node src/agents/issue-refiner/index.ts https://github.com/owner/repo/issues/123

# Or run interactively (prompts for URL)
npx ts-node src/agents/issue-refiner/index.ts
```

### Programmatic

```typescript
import { runIssueRefinerAgent } from './src/agents/issue-refiner/issue-refiner.ts';

await runIssueRefinerAgent('https://github.com/owner/repo/issues/123');
```

## Workflow

1. **Parse Issue URL** — Extract owner, repo, and issue number from the GitHub issue URL
2. **Fetch Issue Details** — Query GitHub API for issue title, body, labels, assignees, state
3. **Check Existing Questions** — Look for existing "Questions for Refinement" section with unanswered questions
4. **Clone Repository** — Clone the repository into a Docker sandbox for project context
5. **Analyze Issue** — Run a deep agent (`createDeepAgent`) to analyze the issue for completeness and generate refinement questions
6. **Extract Structured Questions** — Run an extractor agent (`createAgent` with `toolStrategy`) to convert natural language analysis to structured JSON
7. **Update Issue** — Add the questions as a new "Questions for Refinement" section to the GitHub issue body

## Key Features

### Iterative Refinement

The agent supports iterative refinement cycles:
- First run: Analyzes the issue and adds questions
- User answers questions in the issue description
- Rerun: Detects answered questions, incorporates them into analysis, and adds NEW questions
- Continues until no more questions are needed

### Smart Question Detection

- **Unanswered questions:** If the issue already has unanswered questions, the agent exits early and instructs the user to answer them first
- **Answered questions:** Previously answered questions are parsed and provided as context to the agent so it doesn't ask duplicates
- **Section grouping:** Questions are organized by category (Requirements, Technical Details, Acceptance Criteria, Dependencies, Scope, Other)

### Two-Agent Pattern (Structured Output)

Following the project's structured output pattern:

1. **Worker Agent (Deep Agent)** — Performs analysis and outputs natural language findings
2. **Extractor Agent (Simple Agent)** — Converts natural language to structured JSON using Zod schema

This separation ensures:
- Worker focuses on analysis quality
- Extractor focuses on formatting
- Easier debugging and iteration

## Agent Configuration

### Deep Agent (Refiner)

```typescript
const refinerAgent = createDeepAgent({
  model: llmWithCustomURL,
  memory: [`${targetDir}/AGENTS.md`],
  backend: sandbox,
  systemPrompt: issueRefinerInstructions,
  checkpointer,
  // No responseFormat - natural language output
});
```

### Extractor Agent

```typescript
const agent = createAgent({
  model: model,
  responseFormat: toolStrategy(issueQuestionsSchema),
  systemPrompt: extractorSystemPrompt,
});
```

## Zod Schema

```typescript
const issueQuestionsSchema = z.object({
  questions: z.array(
    z.object({
      section: z.string().describe('Section/category (e.g., "Requirements", "Technical Details", "Acceptance Criteria")'),
      question: z.string().describe('The specific question to ask the issue author'),
      context: z.string().describe('Why this question is important and what information is needed'),
    })
  ),
});
```

## Output Format

Questions are added to the issue in this format:

```markdown
---

## ❓ Questions for Refinement

This section was added by the Issue Refiner agent. Please answer the questions below and update the issue description. Once all questions are answered, you can rerun the agent to continue refinement.

### Requirements

**Q1:** What specific user-facing behavior should this feature provide?

*Context: The issue mentions "improve performance" but doesn't specify what user-facing changes are expected.*

> **Answer:** *(Please provide your answer here)*

### Technical Details

**Q2:** Are there specific APIs or interfaces that need to be implemented?

*Context: Understanding the technical contract will help define the implementation scope.*

> **Answer:** *(Please provide your answer here)*

---

*To rerun the Issue Refiner after answering questions, simply run the agent again on this issue.*
```

## Dependencies

| Dependency | Purpose |
|------------|---------|
| `deepagents` | Deep agent orchestration (`createDeepAgent`) |
| `langchain` | Simple agent for extraction (`createAgent`, `toolStrategy`) |
| `@langchain/openai` | LLM model (DeepSeek via CommandCode OpenAI-compatible API) |
| `octokit` | GitHub API client for fetching/updating issues |
| `docker-sandbox-sandbox` | Docker sandbox for code execution |
| `uuidv7` | Unique thread IDs for checkpointer |
| `zod` | Schema validation for structured output |

## Environment Variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `GITHUB_TOKEN` | Yes | GitHub API authentication |
| `COMMANDCODE_API_KEY` | Yes | LLM API key (via `createSharedModel`) |
| `POSTGRES_CONNECTION_STRING` | No | PostgreSQL for LangGraph checkpointer (defaults to `postgresql://langgraph:langgraph@localhost:5432/langgraph`) |
| `LANGCHAIN_API_KEY` | No | LangSmith tracing (optional) |
| `LANGCHAIN_TRACING_V2` | No | Enable LangSmith tracing (optional) |

## Observability

The agent uses `traceAgent` from `src/observability.ts` to wrap both agent invocations for LangSmith tracing:

- `deepAgentIssueRefiner` — The deep agent analysis
- `issueRefinerExtractor` — The extractor agent

Set `LANGCHAIN_API_KEY` and `LANGCHAIN_TRACING_V2=true` to enable tracing.

## State Persistence

Uses PostgreSQL-backed LangGraph checkpointer (`createPostgresCheckpointer`) for state persistence across agent runs. Each invocation gets a unique `thread_id` via `uuidv7()`.

## Error Handling

- Validates issue URL format before proceeding
- Checks for `GITHUB_TOKEN` and `COMMANDCODE_API_KEY` environment variables
- Handles GitHub API errors gracefully
- Cleans up Docker sandbox in `finally` block
- Exits early if unanswered questions already exist (prevents duplication)

## Integration with Project

The agent follows all project conventions:
- Uses shared `createSharedModel()` from `src/llm.ts`
- Uses shared sandbox config from `src/config.ts`
- Uses shared `DockerSandboxSandbox` from `src/docker-sandbox-sandbox.ts`
- Uses shared observability from `src/observability.ts`
- Uses shared PostgreSQL checkpointer from `src/langgraph-postgres-checkpointer.ts`
- Uses shared utilities from `src/utils.ts`
- Runs `npm ci` in sandbox before agent execution
- Formats code with `npm run format` before commit (if applicable)

## Testing

Run unit tests:
```bash
npm test
```

Integration tests require a real Docker sandbox and are run on host:
```bash
npm run test:integration
```

## Example Scenarios

### Well-defined issue (no questions added)
```
Issue: "Add a new REST endpoint GET /api/users/:id that returns user profile"
→ Agent analyzes and finds: clear requirements, defined API contract, specific scope
→ Output: "No refinement questions identified. The issue appears to be well-defined."
```

### Vague issue (questions added)
```
Issue: "Make the app faster"
→ Agent identifies missing:
  - Requirements: What specific performance metrics? Target response times?
  - Technical Details: Which endpoints/components? Database queries? Caching?
  - Acceptance Criteria: How to measure success? Load test scenarios?
  - Scope: Frontend only? Backend? Database? Infrastructure?
→ Adds 4-6 structured questions to issue
```

### Partially answered (iterative)
```
Issue has 3 questions, user answers 2
→ Agent parses answered questions, incorporates as context
→ Analyzes remaining gaps, adds 2 NEW questions
→ Updates issue with new questions (preserves answered ones)
```