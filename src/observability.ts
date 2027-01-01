import { traceable } from 'langsmith/traceable';

/**
 * Wraps an agent-calling function with LangSmith tracing so every invocation
 * is recorded as a trace. All new agents in this project must be instrumented
 * with this helper (see AGENTS.md).
 *
 * Trace names must be unique per agent/step so traces can be told apart in
 * LangSmith. Use the agent name, e.g. "deepAgentPrAgent",
 * "deepAgentPrMergeMain", "prReviewExtractor",
 * "generateCommitInformationWithBranch".
 *
 * @param name - A human-readable name for the trace (e.g. "deepAgentPrAgent").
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
