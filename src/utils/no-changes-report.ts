import * as z from 'zod';
import { createAgent, toolStrategy } from 'langchain';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { traceAgent } from '../observability.ts';

/**
 * Helpers for handling the "research agent finished but made no changes" case.
 *
 * When a research prompt is a question (e.g. "how does library X behave?"), the
 * agent answers in its final message and leaves the repository untouched. There
 * is nothing to commit, so instead of failing we summarise the agent's findings
 * and print what went wrong and what data is still needed — the user can then
 * paste that, together with the relevant selection, into a new agent run.
 */

/** Structured summary produced when the research agent made no changes. */
export interface NoChangesReport {
  /** Concise summary of what the agent found / answered. */
  findings: string;
  /** Why no changes were made (answered in text, blocked, ambiguous, ...). */
  whatWentWrong: string;
  /** Concrete pieces of information/files the agent needs from the user. */
  neededData: string[];
  /** A ready-to-paste prompt for a follow-up research agent run. */
  followUpPrompt: string;
}

/** Returns the LangChain message type ("ai", "human", "tool", ...) or null. */
function messageType(message: unknown): string | null {
  if (typeof message !== 'object' || message === null) return null;
  const candidate = message as { getType?: unknown; _getType?: unknown };
  if (typeof candidate.getType === 'function') {
    return (candidate.getType as () => string)();
  }
  if (typeof candidate._getType === 'function') {
    return (candidate._getType as () => string)();
  }
  return null;
}

/** Extracts plain text from a message's `content` (string or content blocks). */
function messageText(message: unknown): string {
  if (typeof message !== 'object' || message === null) return '';
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (typeof block === 'string') return block;
      if (typeof block !== 'object' || block === null) return '';
      const typed = block as { type?: unknown; text?: unknown };
      return typed.type === 'text' && typeof typed.text === 'string' ? typed.text : '';
    })
    .filter((part) => part.length > 0)
    .join('\n')
    .trim();
}

/**
 * Extracts the text of the last AI message found in a deep-agent stream update
 * chunk (`streamMode: 'updates'`), or null when the chunk carries no AI text.
 *
 * AI messages that only hold tool calls have empty content and are skipped, so
 * the result is the last assistant text the agent produced.
 */
export function extractAiMessageTextFromChunk(chunk: unknown): string | null {
  if (typeof chunk !== 'object' || chunk === null) return null;
  let latest: string | null = null;
  for (const update of Object.values(chunk as Record<string, unknown>)) {
    if (typeof update !== 'object' || update === null) continue;
    const messages = (update as { messages?: unknown }).messages;
    if (!Array.isArray(messages)) continue;
    for (const message of messages) {
      if (messageType(message) !== 'ai') continue;
      const text = messageText(message);
      if (text) latest = text;
    }
  }
  return latest;
}

/** Formats the no-changes report for console output. */
export function formatNoChangesReport(report: NoChangesReport): string {
  const neededData =
    report.neededData.length > 0
      ? report.neededData.map((item) => `- ${item}`).join('\n')
      : '- (none)';
  return [
    '=== NO CHANGES TO COMMIT ===',
    'The research agent finished without modifying the repository, so no branch or pull request was created.',
    '',
    '## Findings',
    report.findings.trim(),
    '',
    '## What went wrong',
    report.whatWentWrong.trim(),
    '',
    '## Data needed from you',
    neededData,
    '',
    '## Suggested follow-up prompt',
    report.followUpPrompt.trim(),
  ].join('\n');
}

const noChangesReportSchema = z.object({
  findings: z.string().describe('A concise summary of what the research agent found or answered.'),
  whatWentWrong: z
    .string()
    .describe(
      'Why the agent produced no repository changes (e.g. the request was a question, it was blocked, or the prompt was ambiguous).'
    ),
  neededData: z
    .array(z.string())
    .describe(
      'Concrete pieces of data the agent still needs from the user (file paths, error output, library versions, code snippets).'
    ),
  followUpPrompt: z
    .string()
    .describe(
      'A ready-to-paste prompt for a follow-up research agent run, including the context the user should paste along with their selection.'
    ),
});

const summarizerSystemPrompt = `You are a summarisation agent. A research agent ran inside a sandboxed repository and finished WITHOUT making any changes to the files, so there is no git diff to commit.

You are given:
1. The user's original request.
2. The research agent's final message (its findings).

Produce a structured report:
- findings: what the agent actually found or answered (condensed, preserving concrete details such as file paths, library names, versions and API names).
- whatWentWrong: why nothing was committed. Be explicit if the request was a question/exploration task that legitimately required no code changes, or if the agent got stuck (missing information, blocked command, ambiguous request).
- neededData: a list of the specific data the agent still needs from the user to make progress (e.g. "contents of package.json", "the output of npm ls <pkg>", "the failing test name"). Use an empty array when the agent already had everything it needed.
- followUpPrompt: a self-contained prompt the user can paste into a new research agent run, which restates the goal, what has been established so far, and what additional data the user is expected to attach.

Do not invent facts that are not in the agent's final message.`;

/**
 * Turns a research agent's final message into a structured no-changes report
 * (findings / what went wrong / data needed / follow-up prompt).
 *
 * Follows the repo's two-agent pattern: the deep agent does the work, this
 * lightweight extractor agent structures its output.
 */
export async function summariseNoChanges(
  model: BaseLanguageModel,
  userMessage: string,
  agentFinalMessage: string
): Promise<NoChangesReport> {
  const agent = createAgent({
    model,
    responseFormat: toolStrategy(noChangesReportSchema),
    systemPrompt: summarizerSystemPrompt,
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    {
      structuredResponse?: NoChangesReport | null;
      messages?: unknown[];
    }
  >('researchNoChangesSummarizer', async (args) => agent.invoke(args));

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Original request:\n\n${userMessage}\n\nResearch agent's final message:\n\n${
          agentFinalMessage.trim() || '(the agent produced no final message)'
        }\n\nPlease produce the structured report.`,
      },
    ],
  });

  if (result.structuredResponse === undefined || result.structuredResponse === null) {
    console.error('Messages from summarizer agent:', result.messages);
    return {
      findings: agentFinalMessage.trim() || '(no final message from the research agent)',
      whatWentWrong:
        'The research agent made no changes to the repository and its output could not be summarised into structured form.',
      neededData: [],
      followUpPrompt: userMessage,
    };
  }

  return result.structuredResponse;
}
