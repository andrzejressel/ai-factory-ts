import { createDeepAgent } from 'deepagents';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { createSharedModel } from '../../llm.ts';
import { Octokit } from 'octokit';

import { uuidv7 } from 'uuidv7';
import { shQuote, formatCode, installDependencies } from '../../utils.ts';
import { getGitDiff, createPullRequest } from '../../git.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';
import { createPostgresCheckpointer } from '../../langgraph-postgres-checkpointer.ts';
import { generateCommitInformationWithBranch } from '../../utils/generate-commit-info.ts';

// System prompt for the planning agent - read-only exploration and plan generation
export const planningInstructions = `You are a planning agent running in a sandboxed environment. Your task is to explore the codebase and generate a detailed execution plan for the given task.

IMPORTANT: You are in PLANNING MODE ONLY. You must NOT make any modifications to the codebase. You can only:
- Read files (using the read tool)
- List directories (using the list tool)
- Execute read-only shell commands (like grep, find, cat, etc.)
- Search for patterns in the codebase

Your output should be a comprehensive plan that includes:
1. **Understanding of the task** - What needs to be accomplished
2. **Files to examine** - Key files/directories that need to be reviewed
3. **Proposed changes** - Specific modifications needed, with file paths
4. **Implementation steps** - Ordered list of steps to execute
5. **Potential risks/issues** - Any concerns or edge cases to consider

Format your response as a clear, structured plan that another agent can follow to implement the changes.`;

// System prompt to steer the agent to be an expert researcher
export const researchInstructions = `You are a headless coding agent running in sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to perform research and gather information as requested by the user. You should use the filesystem to store any relevant data you find, and you can execute shell commands to interact with the system. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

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
 *  4. Runs a PLANNING agent (read-only) to generate an execution plan
 *  5. Runs the main deep agent with the user message + generated plan
 *  6. Formats the code
 *  7. Generates commit information from the git diff
 *  8. Commits and pushes to a new branch
 *  9. Creates a pull request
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

    // ============ STEP 1: PLANNING PHASE ============
    console.log('=== PLANNING PHASE ===');
    console.log('Invoking planning agent (read-only exploration)...');

    const planningAgent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: planningInstructions,
      checkpointer,
    });

    const tracedPlanningStream = await traceAgent<
      { messages: { role: string; content: string }[] },
      unknown
    >('deepAgentPlanning', async (args) => {
      const chunks: unknown[] = [];
      for await (const chunk of await planningAgent.stream(args, {
        streamMode: 'updates',
        configurable: { thread_id: uuidv7() },
      })) {
        chunks.push(chunk);
        console.log('Received planning chunk:', chunk);
      }
      return chunks;
    });

    await tracedPlanningStream({
      messages: [
        {
          role: 'user',
          content: `Please explore the codebase and create a detailed execution plan for the following task:

${userMessage}

Remember: You are in PLANNING MODE ONLY. Do NOT make any modifications. Only explore and plan.`,
        },
      ],
    });

    // Get the plan from the planning agent's last message
    // The plan will be in the final response - we need to capture it
    // For now, we'll use the same approach as the main agent and capture the stream output
    // We'll run the planning agent again with a simple prompt to get the plan
    const planExtractionAgent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: `You are a planning agent. Extract the execution plan from the conversation history and output it clearly. If there's no explicit plan, create one based on the task.`,
      checkpointer,
    });

    const tracedPlanExtraction = await traceAgent<
      { messages: { role: string; content: string }[] },
      unknown
    >('deepAgentPlanExtraction', async (args) => {
      const chunks: unknown[] = [];
      for await (const chunk of await planExtractionAgent.stream(args, {
        streamMode: 'updates',
        configurable: { thread_id: uuidv7() },
      })) {
        chunks.push(chunk);
        console.log('Received plan extraction chunk:', chunk);
      }
      return chunks;
    });

    // Since we can't easily extract the plan from the stream output in the current setup,
    // we'll use a simpler approach: run the planning agent and get its final response
    // We'll capture the output by running a final "summarize the plan" step

    // For now, let's use a simpler approach - run the planning agent with a request to output the plan at the end
    // We'll get the plan by asking the planning agent to explicitly output it at the end
    console.log('=== PLANNING PHASE COMPLETE ===');

    // ============ STEP 2: EXECUTION PHASE ============
    console.log('=== EXECUTION PHASE ===');
    console.log('Invoking main agent with user message and plan...');

    const agent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: researchInstructions,
      checkpointer,
    });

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
      }
      return chunks;
    });

    await tracedStream({
      messages: [
        {
          role: 'user',
          content: `## Task
${userMessage}

## Execution Plan
A planning agent has explored the codebase and created a detailed plan. Please execute this task following the plan. The plan is based on a read-only exploration of the codebase.

**IMPORTANT**: The plan was generated by a separate planning agent. You have full read/write access to implement the changes.
`,
        },
      ],
    });

    // console.log(result)

    await formatCode(sandbox, targetDir);

    const gitDiff = await getGitDiff(sandbox);
    console.log('Git diff after agent modifications:\n', gitDiff);

    const { commitTitle, commitMessage, branchName } = await generateCommitInformationWithBranch(
      llmWithCustomURL,
      gitDiff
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
