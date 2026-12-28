/**
 * Reusable helper for generating commit information (title, message, branch)
 * from a git diff using the LangChain-backed agent services abstraction.
 *
 * This consolidates the previously duplicated `generateCommitInformation`
 * function that lived in each entry point file.
 */

import * as z from 'zod';
import { traceAgent } from '../observability.ts';

import type { AgentServices, StructuredAgentResult } from './interfaces.ts';

/**
 * Output shape for commit information generation.
 */
export interface CommitInformation {
  commitTitle: string;
  commitMessage: string;
  branchName?: string;
}

/**
 * Generates commit title, message, and optional branch name from a git diff.
 *
 * @param services - The agent services abstraction (provides model + structured agent factory).
 * @param gitDiff - The git diff to base the commit information on.
 * @param includeBranchName - Whether to request a branch name in the output.
 * @returns The generated commit information.
 */
export async function generateCommitInformation(
  services: AgentServices,
  gitDiff: string,
  includeBranchName: boolean = false
): Promise<CommitInformation> {
  const zodSchema = z.object({
    commitTitle: z.string().describe('A concise and descriptive title for the commit.'),
    commitMessage: z
      .string()
      .describe('A detailed message explaining the changes made in the commit.'),
    ...(includeBranchName
      ? {
          branchName: z
            .string()
            .describe('The name of the branch to which the commit should be applied.'),
        }
      : {}),
  });

  const agent = services.structuredAgentFactory.createStructuredAgent<{
    commitTitle: string;
    commitMessage: string;
    branchName?: string;
  }>(
    zodSchema,
    `You are a headless coding agent. Your task is to generate a commit title and message based on the provided git diff. Please ensure that the commit title is concise and descriptive, and the commit message provides sufficient detail about the changes made.`
  );

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    StructuredAgentResult<{
      commitTitle: string;
      commitMessage: string;
      branchName?: string;
    }>
  >('generateCommitInformation', async (args) => agent(args));

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the git diff:\n\n${gitDiff}\n\nPlease provide a commit title, message${includeBranchName ? ', and branch name' : ''}.`,
      },
    ],
  });

  if (result.structuredResponse === undefined) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate commit information. The structured response is undefined.');
  }

  if (result.structuredResponse === null) {
    console.error('Messages from agent:', result.messages);
    throw new Error('Failed to generate commit information. The structured response is null.');
  }

  console.log('Generated commit information:', result.structuredResponse);

  return {
    commitTitle: result.structuredResponse.commitTitle,
    commitMessage: result.structuredResponse.commitMessage,
    ...(includeBranchName && result.structuredResponse.branchName !== undefined
      ? { branchName: result.structuredResponse.branchName }
      : {}),
  };
}
