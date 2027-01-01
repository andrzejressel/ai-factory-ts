import * as z from 'zod';
import { createAgent, toolStrategy } from 'langchain';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { traceAgent } from '../observability.ts';

export interface CommitInfoWithBranch {
  commitTitle: string;
  commitMessage: string;
  branchName: string;
}

export interface CommitInfo {
  commitTitle: string;
  commitMessage: string;
}

/**
 * Core function to generate commit title and message from a git diff.
 * Does not include branch name or original prompt appending.
 *
 * @param traceName - Name of the LangSmith trace to record for this invocation.
 *                    Each public wrapper passes its own name so traces are distinguishable.
 */
async function generateCoreCommitInfo(
  model: BaseLanguageModel,
  gitDiff: string,
  traceName: string
): Promise<{ commitTitle: string; commitMessage: string }> {
  const zodSchema = z.object({
    commitTitle: z.string().describe('A concise and descriptive title for the commit.'),
    commitMessage: z
      .string()
      .describe('A detailed message explaining the changes made in the commit.'),
  });

  const agent = createAgent({
    model,
    responseFormat: toolStrategy(zodSchema),
    systemPrompt: `You are a headless coding agent. Your task is to generate a commit title and message based on the provided git diff. Please ensure that the commit title is concise and descriptive, and the commit message provides sufficient detail about the changes made.`,
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    {
      structuredResponse?: {
        commitTitle: string;
        commitMessage: string;
      } | null;
      messages?: unknown[];
    }
  >(traceName, async (args) => agent.invoke(args));

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the git diff:\n\n${gitDiff}\n\nPlease provide a commit title and message.`,
      },
    ],
  });

  console.log('Generated commit information:', result.structuredResponse);

  if (result.structuredResponse === undefined) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate commit information. The structured response is undefined.');
  }

  if (result.structuredResponse === null) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate commit information. The structured response is null.');
  }

  return result.structuredResponse;
}

/**
 * Appends the original user prompt to a commit message under a dedicated
 * "## Original Prompt" section so the request that triggered the commit is
 * preserved in the commit description (traceability).
 */
export function appendOriginalPrompt(commitMessage: string, originalPrompt: string): string {
  return `${commitMessage}\n\n## Original Prompt\n\n${originalPrompt}`;
}

/**
 * Generates commit information including a branch name.
 * Validates that the branch name is NOT "main" or "master" - throws if it is.
 * This check is part of the function's contract; callers do not need to validate.
 *
 * When `originalPrompt` is provided, it is appended to the commit message under
 * an "## Original Prompt" section so the commit (e.g. the first commit created
 * by the research agent) records the request that produced it.
 */
export async function generateCommitInformationWithBranch(
  model: BaseLanguageModel,
  gitDiff: string,
  originalPrompt?: string
): Promise<CommitInfoWithBranch> {
  const zodSchema = z.object({
    commitTitle: z.string().describe('A concise and descriptive title for the commit.'),
    commitMessage: z
      .string()
      .describe('A detailed message explaining the changes made in the commit.'),
    branchName: z
      .string()
      .describe(
        "The name of the branch to which the commit should be applied. MUST NOT BE 'main' or 'master'."
      ),
  });

  const agent = createAgent({
    model,
    responseFormat: toolStrategy(zodSchema),
    systemPrompt: `You are a headless coding agent. Your task is to generate a commit title, message, and branch name based on the provided git diff. Please ensure that the commit title is concise and descriptive, the commit message provides sufficient detail about the changes made, and the branch name is descriptive and follows Git naming conventions. The branch name MUST NOT be "main" or "master".`,
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    {
      structuredResponse?: {
        commitTitle: string;
        commitMessage: string;
        branchName: string;
      } | null;
      messages?: unknown[];
    }
  >('generateCommitInformationWithBranch', async (args) => agent.invoke(args));

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the git diff:\n\n${gitDiff}\n\nPlease provide a commit title, message, and branch name.`,
      },
    ],
  });

  console.log('Generated commit information:', result.structuredResponse);

  if (result.structuredResponse === undefined) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate commit information. The structured response is undefined.');
  }

  if (result.structuredResponse === null) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate commit information. The structured response is null.');
  }

  const { branchName } = result.structuredResponse;
  const trimmedBranchName = branchName.trim();

  // Contract: validate branch name is not main or master
  if (trimmedBranchName.toLowerCase() === 'main' || trimmedBranchName.toLowerCase() === 'master') {
    throw new Error(
      'Proposed branch name is "main" or "master". Refusing to commit directly to main or master.'
    );
  }

  return {
    commitTitle: result.structuredResponse.commitTitle,
    commitMessage:
      originalPrompt === undefined
        ? result.structuredResponse.commitMessage
        : appendOriginalPrompt(result.structuredResponse.commitMessage, originalPrompt),
    branchName: trimmedBranchName,
  };
}

/**
 * Generates commit information for an existing branch (no new branch name needed).
 * Appends the original prompt to the commit message for traceability.
 */
export async function generateCommitInformationForExistingBranch(
  model: BaseLanguageModel,
  gitDiff: string,
  originalPrompt: string
): Promise<CommitInfo> {
  const core = await generateCoreCommitInfo(
    model,
    gitDiff,
    'generateCommitInformationForExistingBranch'
  );

  // Append the original prompt to the commit message so it is preserved in the commit description.
  return {
    commitTitle: core.commitTitle,
    commitMessage: appendOriginalPrompt(core.commitMessage, originalPrompt),
  };
}
