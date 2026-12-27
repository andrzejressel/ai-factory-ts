import { traceable } from 'langsmith/traceable';

/**
 * Initializes LangSmith observability for this project.
 *
 * Reads the following environment variables (standard LangSmith / LangChain vars):
 *   - LANGCHAIN_TRACING_V2  (set to "true" to enable tracing)
 *   - LANGCHAIN_API_KEY / LANGSMITH_API_KEY
 *   - LANGCHAIN_PROJECT     (project name, defaults to "ai-factory-ts")
 *
 * Call this once at application startup before any agents are created.
 */
export function initLangSmith(): void {
  // Enable LangSmith tracing if the API key is present.
  const apiKey = process.env['LANGCHAIN_API_KEY'] ?? process.env['LANGSMITH_API_KEY'];
  if (apiKey) {
    process.env['LANGCHAIN_TRACING_V2'] = 'true';
    process.env['LANGCHAIN_PROJECT'] ??= 'ai-factory-ts';
    console.log(
      '[observability] LangSmith tracing enabled (project:',
      process.env['LANGCHAIN_PROJECT'],
      ')'
    );
  } else {
    console.log(
      '[observability] LangSmith tracing disabled: set LANGCHAIN_API_KEY (or LANGSMITH_API_KEY) and LANGCHAIN_TRACING_V2=true to enable.'
    );
  }
}

/**
 * Wraps an agent-calling function with LangSmith tracing so every invocation
 * is recorded as a trace. All new agents in this project must be instrumented
 * with this helper (see AGENTS.md).
 *
 * @param name - A human-readable name for the trace (e.g. "generateCommitInformation").
 * @param fn   - The async function to trace (the agent invocation logic).
 * @returns The traced version of `fn`.
 */
export function traceAgent<TArgs, TResult>(
  name: string,
  fn: (args: TArgs) => Promise<TResult>
): (args: TArgs) => Promise<TResult> {
  const traced = traceable(fn, {
    name,
    // The run type is "chain" for agent invocations.
    run_type: 'chain',
  });
  return traced as unknown as (args: TArgs) => Promise<TResult>;
}
