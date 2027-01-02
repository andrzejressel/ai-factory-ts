import { createDeepAgent, createFilesystemMiddleware, type SubAgent } from 'deepagents';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { createSharedModel } from '../../llm.ts';
import { Octokit } from 'octokit';

import { uuidv7 } from 'uuidv7';
import { shQuote, formatCode, installDependencies } from '../../utils.ts';
import { getGitDiffOrEmpty, createPullRequest } from '../../git.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';
import { createPostgresCheckpointer } from '../../langgraph-postgres-checkpointer.ts';
import { generateCommitInformationWithBranch } from '../../utils/generate-commit-info.ts';
import {
  extractAiMessageTextFromChunk,
  formatNoChangesReport,
  summariseNoChanges,
} from '../../utils/no-changes-report.ts';

// System prompt to steer the agent to be an expert researcher
export const researchInstructions = `You are a headless coding agent running in sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to perform research and gather information as requested by the user. You should use the filesystem to store any relevant data you find, and you can execute shell commands to interact with the system. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory

## Leave your changes uncommitted in the working tree

After you finish, the harness stages everything with \`git add -A\` and takes \`git diff --cached\` from the working tree. That diff is the ONLY input used to generate the commit title, the commit message and the pull request title/description. **If that diff is empty, the run produces nothing: no branch, no commit and no pull request are created.** So:
- Do NOT run \`git commit\`, \`git stash\`, \`git checkout\`, \`git reset\` or any other command that commits, discards, hides or reverts your work. The harness performs the commit itself; your edits must stay as uncommitted working-tree modifications (or new untracked files).
- Never leave the repository in a clean state — every task must end with a non-empty diff.

### Revert tasks ("revert X", "undo commit Y", "remove change Z")

A naive \`git revert <sha>\` creates a new commit on its own, leaving the working tree clean. The resulting \`git diff --cached\` is empty, so the flow fails with nothing to commit. Instead, keep the revert as working-tree changes:
- Use \`git revert --no-commit <sha>\` (it may be repeated for several commits), or \`git show <sha> | git apply --reverse\` / \`git apply -R\`, or simply edit the files back by hand.
- Verify with \`git status\` / \`git diff\` that the reverted changes are present and uncommitted before you finish.
- The same rule applies when the requested change is a no-op: if reverting X would produce no diff at all, say so in your final message instead of silently ending with an empty diff.

## Delegating third-party library research

Before writing code that depends on how a third-party library actually behaves (APIs, options, defaults, internal implementation), delegate the exploration of \`node_modules\` to the \`code-researcher\` subagent via the \`task\` tool. Do not read or grep \`node_modules\` in your own context — a single broad search there can inject tens of thousands of tokens into this conversation. Use the subagent's concise, cited answer instead.`;

// System prompt for the read-only code-researcher subagent.
export const codeResearcherInstructions = `You are a read-only code researcher. Search the repository — especially node_modules/<pkg> —
with ls/glob/grep/read_file and answer the question you were given.
- Return ONLY the answer: a short summary (<= 400 words) with file:line citations.
- Never paste file contents or raw search output into your final message.
- If the answer does not fit in 400 words, cite the exact file:line ranges the caller should read itself.
- If you can't find it, say what you checked and what's missing.`;

/**
 * Declarative spec for the read-only `code-researcher` subagent.
 *
 * The subagent gets its own message history, so searching `node_modules` does
 * not bloat the parent agent's context: the parent only receives the
 * subagent's final answer as a single `task` ToolMessage. It shares the
 * parent's sandbox backend, so files it reads are the same files the parent
 * can edit, and its filesystem middleware is replaced with a read-only tool
 * set (no write_file/edit_file/delete/execute).
 */
export function createCodeResearcherSubagent(sandbox: DockerSandboxSandbox): SubAgent {
  return {
    name: 'code-researcher',
    description:
      'Read-only researcher for third-party library source code (node_modules). Use it whenever you ' +
      'need to know how a dependency actually behaves — APIs, options, defaults, internal implementation — ' +
      'instead of reading node_modules yourself. Returns a concise summary with file:line citations.',
    systemPrompt: codeResearcherInstructions,
    middleware: [
      createFilesystemMiddleware({
        backend: sandbox,
        tools: ['ls', 'read_file', 'glob', 'grep'],
      }),
    ],
  };
}

// const DirectoriesInfo = z.object({
//     directories: z.array(z.string()).describe("List of directories in the root directory"),
//     files: z.array(z.string()).describe("List of files in the root directory"),
// });

//
async function cloneRepository(
  sandbox: DockerSandboxSandbox,
  repoUrl: string,
  targetDir: string
): Promise<void> {
  const commandResponse = await sandbox.execute(`git clone ${repoUrl} ${targetDir}`);
  if (commandResponse.exitCode !== 0) {
    throw new Error(
      `Failed to clone repository. Exit code: ${commandResponse.exitCode}. Output: ${commandResponse.output}`
    );
  }
}

/**
 * Runs the research agent workflow:
 *  1. Creates a Docker sandbox
 *  2. Clones the repository into the sandbox
 *  3. Installs dependencies
 *  4. Runs a deep agent with the user-provided message
 *  5. Formats the code
 *  6. Generates commit information from the git diff
 *  7. Commits and pushes to a new branch
 *  8. Creates a pull request
 *
 * @param userMessage - The user's research/coding request
 */
export async function runResearchAgent(userMessage: string): Promise<void> {
  console.log('Creating sandbox...');
  const sandbox = await DockerSandboxSandbox.create({
    kit: await getSandboxKit(),
    allowedNetworks: await getSandboxNetworkUrls(),
  });
  console.log('Sandbox created. Starting agent...');

  try {
    const llmWithCustomURL = createSharedModel();

    const octokit = new Octokit({
      auth:
        process.env['GITHUB_TOKEN'] ||
        (() => {
          throw new Error('GITHUB_TOKEN environment variable is not set');
        })(),
    });

    const targetDir = '/home/agent/workspace/code';

    const checkpointer = createPostgresCheckpointer(
      process.env['POSTGRES_CONNECTION_STRING'] ||
        'postgresql://langgraph:langgraph@localhost:5432/langgraph'
    );

    console.log(`Cloning repository into ${targetDir}...`);

    await cloneRepository(sandbox, 'https://github.com/andrzejressel/ai-factory-ts.git', targetDir);

    console.log(`Repository cloned into ${targetDir}.`);

    await installDependencies(sandbox, targetDir);

    const agent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: researchInstructions,
      checkpointer,
      subagents: [createCodeResearcherSubagent(sandbox)],
    });

    console.log('Invoking agent with user-provided message...');

    const finalMessage: { text: string | null } = { text: null };

    const tracedStream = await traceAgent<
      { messages: { role: string; content: string }[] },
      unknown
    >('deepAgentResearch', async (args) => {
      const chunks: unknown[] = [];
      for await (const chunk of await agent.stream(args, {
        streamMode: 'updates',
        configurable: { thread_id: uuidv7() },
      })) {
        chunks.push(chunk);
        console.log('Received chunk:', chunk);
        // Keep the last AI text seen so we can still report the agent's
        // findings when it made no repository changes.
        const text = extractAiMessageTextFromChunk(chunk);
        if (text) finalMessage.text = text;
      }
      return chunks;
    });

    await tracedStream({
      messages: [
        {
          role: 'user',
          content: userMessage,
        },
      ],
    });

    // console.log(result)

    await formatCode(sandbox, targetDir);

    const gitDiff = await getGitDiffOrEmpty(sandbox);
    console.log('Git diff after agent modifications:\n', gitDiff);

    if (!gitDiff.trim()) {
      // The agent answered the request without touching the repository (typical
      // for research questions). Nothing to commit — instead summarise what it
      // found, what went wrong, and which data the user still needs to supply.
      console.log('No repository changes to commit. Summarising the agent findings...');
      const report = await summariseNoChanges(
        llmWithCustomURL,
        userMessage,
        finalMessage.text ?? ''
      );
      console.log(formatNoChangesReport(report));
      return;
    }

    const { commitTitle, commitMessage, branchName } = await generateCommitInformationWithBranch(
      llmWithCustomURL,
      gitDiff,
      userMessage
    );
    console.log('Generated commit title:', commitTitle);
    console.log('Generated commit message:', commitMessage);
    console.log('Generated branch name:', branchName);

    const commandResponse1 = await sandbox.execute(
      `cd /home/agent/workspace/code && git checkout -b ${shQuote(branchName)} && git add . && git commit -m ${shQuote(commitTitle)} -m ${shQuote(commitMessage)} && git push origin ${shQuote(branchName)}`
    );
    if (commandResponse1.exitCode !== 0) {
      console.error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
      console.error(`Output: ${commandResponse1.output}`);
      throw new Error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
    }

    await createPullRequest(
      llmWithCustomURL,
      octokit,
      'andrzejressel',
      'ai-factory-ts',
      branchName,
      'main',
      commitTitle,
      commitMessage
    );
  } catch (error) {
    console.error('=== WORKFLOW FAILED ===');
    console.error(error);
    console.error('\n=== DEBUG: The prompt that was used ===');
    console.error(userMessage);
    console.error('=== END DEBUG ===\n');
    throw error;
  } finally {
    await sandbox.close();
  }
}
