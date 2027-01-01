import { createDeepAgent } from 'deepagents';
import { createAgent, toolStrategy } from 'langchain';
import { DockerSandboxSandbox } from '../../docker-sandbox-sandbox.ts';
import { createSharedModel } from '../../llm.ts';
import { Octokit } from 'octokit';

import { uuidv7 } from 'uuidv7';
import { shQuote, formatCode, installDependencies } from '../../utils.ts';
import { traceAgent } from '../../observability.ts';
import { getSandboxKit, getSandboxNetworkUrls } from '../../config.ts';
import { createPostgresCheckpointer } from '../../langgraph-postgres-checkpointer.ts';
import { toolReasoningMiddleware } from '../../middleware/toolReasoningMiddleware.ts';
import * as z from 'zod';

// Zod schema for structured issue refinement questions output
const issueQuestionsSchema = z.object({
  questions: z.array(
    z.object({
      section: z
        .string()
        .describe(
          'Section/category of the question (e.g., "Requirements", "Technical Details", "Acceptance Criteria")'
        ),
      question: z.string().describe('The specific question to ask the issue author'),
      context: z.string().describe('Why this question is important and what information is needed'),
    })
  ),
});

export interface IssueQuestion {
  section: string;
  question: string;
  context: string;
}

// System prompt for the issue refiner agent - performs analysis and outputs findings in natural language
const issueRefinerInstructions = `You are a headless coding agent running in a sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to analyze a GitHub issue and determine what clarification questions need to be asked to refine the ticket.

You will be given:
1. The issue title, body, and metadata from GitHub
2. Access to the full codebase at /home/agent/workspace/code (for context on the project)

Your job is to:
1. Analyze the issue for completeness, clarity, and actionability
2. Identify missing information, ambiguities, or areas that need clarification
3. Consider the project context when evaluating the issue
4. Provide a comprehensive analysis with specific questions that would help refine the ticket

For each question you identify, provide:
- **Section** (category: "Requirements", "Technical Details", "Acceptance Criteria", "Dependencies", "Scope", "Other")
- **Question** (the specific question to ask the issue author)
- **Context** (why this question is important and what information is needed)

Output your analysis findings as a detailed natural language analysis in your FINAL message. Include all findings with sections, questions, and context.`;

const extractorSystemPrompt = `You are an extraction agent. Your task is to parse the issue refinement analysis from the previous agent and convert it into a structured JSON array of questions.

Each question must have:
- section: string (category: "Requirements", "Technical Details", "Acceptance Criteria", "Dependencies", "Scope", "Other")
- question: string (the specific question to ask the issue author)
- context: string (why this question is important and what information is needed)

Output ONLY the JSON object in your final message. No additional text.`;

/**
 * Parses a GitHub issue URL into its components.
 *
 * Supports URLs like:
 *   https://github.com/owner/repo/issues/123
 *   https://github.com/owner/repo/issues/123/
 */
function parseIssueUrl(issueUrl: string): { owner: string; repo: string; issueNumber: number } {
  const match = issueUrl.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/);
  if (!match) {
    throw new Error(
      `Invalid GitHub issue URL: ${issueUrl}. Expected format: https://github.com/owner/repo/issues/123`
    );
  }
  return {
    owner: match[1],
    repo: match[2],
    issueNumber: parseInt(match[3], 10),
  };
}

/**
 * Clones a repository into the target directory inside the sandbox.
 */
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
 * Extracts structured issue questions from the refiner agent's natural language output.
 */
async function extractStructuredQuestions(
  model: ReturnType<typeof createSharedModel>,
  refinerAnalysis: string
): Promise<IssueQuestion[]> {
  const agent = createAgent({
    model: model,
    responseFormat: toolStrategy(issueQuestionsSchema),
    systemPrompt: extractorSystemPrompt,
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    {
      structuredResponse?: { questions: IssueQuestion[] } | null;
      messages?: unknown[];
    }
  >('issueRefinerExtractor', async (args) =>
    agent.invoke(args, { configurable: { thread_id: uuidv7() } })
  );

  const result = await tracedInvoke({
    messages: [
      {
        role: 'user',
        content: `Here is the issue refinement analysis from the previous agent. Extract the questions as a structured JSON object:\n\n${refinerAnalysis}`,
      },
    ],
  });

  if (result.structuredResponse === undefined) {
    console.error('Messages from extractor agent:', result.messages);
    throw new Error(
      'Failed to extract structured issue questions. The structured response is undefined.'
    );
  }

  if (result.structuredResponse === null) {
    console.error('Messages from extractor agent:', result.messages);
    throw new Error(
      'Failed to extract structured issue questions. The structured response is null.'
    );
  }

  return result.structuredResponse.questions;
}

/**
 * Adds a "Questions for Refinement" section to the GitHub issue body.
 */
async function addQuestionsToIssue(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  questions: IssueQuestion[]
): Promise<void> {
  // First, get the current issue body
  const issueResponse = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
  const currentBody = issueResponse.data.body ?? '';

  // Build the questions section
  let questionsSection = '\n\n---\n\n## ❓ Questions for Refinement\n\n';
  questionsSection += `This section was added by the Issue Refiner agent. Please answer the questions below and update the issue description. Once all questions are answered, you can rerun the agent to continue refinement.\n\n`;

  // Group questions by section
  const questionsBySection: Record<string, IssueQuestion[]> = {};
  for (const q of questions) {
    if (!questionsBySection[q.section]) {
      questionsBySection[q.section] = [];
    }
    questionsBySection[q.section].push(q);
  }

  for (const [section, sectionQuestions] of Object.entries(questionsBySection)) {
    questionsSection += `### ${section}\n\n`;
    for (let i = 0; i < sectionQuestions.length; i++) {
      const q = sectionQuestions[i];
      questionsSection += `**Q${i + 1}:** ${q.question}\n\n`;
      questionsSection += `*Context: ${q.context}*\n\n`;
      questionsSection += `> **Answer:** *(Please provide your answer here)*\n\n`;
    }
  }

  questionsSection +=
    '---\n\n*To rerun the Issue Refiner after answering questions, simply run the agent again on this issue.*';

  const newBody = currentBody + questionsSection;

  // Update the issue
  await octokit.rest.issues.update({
    owner,
    repo,
    issue_number: issueNumber,
    body: newBody,
  });

  console.log('Added questions section to issue.');
}

/**
 * Checks if the issue already has a "Questions for Refinement" section with unanswered questions.
 */
function hasUnansweredQuestions(issueBody: string): boolean {
  const questionsSectionMatch = issueBody.match(
    /## ❓ Questions for Refinement([\s\S]*?)(?:---|$)/
  );
  if (!questionsSectionMatch) {
    return false;
  }

  const sectionContent = questionsSectionMatch[1];
  // Check if there are unanswered questions (marked with "(Please provide your answer here)")
  const unansweredMatches = sectionContent.match(/Answer:\s*\(Please provide your answer here\)/g);
  return unansweredMatches !== null && unansweredMatches.length > 0;
}

/**
 * Parses answered questions from the issue body and returns structured data.
 */
function parseAnsweredQuestions(issueBody: string): Record<string, string> | null {
  const questionsSectionMatch = issueBody.match(
    /## ❓ Questions for Refinement([\s\S]*?)(?:---|$)/
  );
  if (!questionsSectionMatch) {
    return null;
  }

  const sectionContent = questionsSectionMatch[1];
  const answers: Record<string, string> = {};

  // Parse questions and answers - look for Q# patterns with answers
  const questionBlocks = sectionContent.split(/\*\*Q\d+:\*\*/);
  for (const block of questionBlocks) {
    const questionMatch = block.match(
      /^\s*(.+?)\n\n\*Context: (.+?)\*\n\n>\s*\*\*Answer:\*\s*(.+)/s
    );
    if (questionMatch) {
      const question = questionMatch[1].trim();
      const answer = questionMatch[3].trim();
      if (answer && answer !== '(Please provide your answer here)') {
        answers[question] = answer;
      }
    }
  }

  return Object.keys(answers).length > 0 ? answers : null;
}

/**
 * Runs the issue refiner agent workflow:
 *  1. Parses the issue URL to get owner, repo, and issue number.
 *  2. Queries the GitHub API for the issue details.
 *  3. Checks if there's an existing questions section with unanswered questions.
 *  4. If there are answered questions, incorporates them into the analysis.
 *  5. Clones the repository into the sandbox (for project context).
 *  6. Runs a deep agent to analyze the issue and generate refinement questions.
 *  7. Runs an extractor agent to convert the analysis to structured output.
 *  8. If there are new questions, adds them to the issue.
 *
 * @param issueUrl - GitHub issue URL (e.g. https://github.com/owner/repo/issues/123)
 */
export async function runIssueRefinerAgent(issueUrl: string): Promise<void> {
  console.log('=== Issue Refiner Agent Workflow ===');
  console.log(`Issue URL: ${issueUrl}`);

  // 1. Parse the issue URL
  const { owner, repo, issueNumber } = parseIssueUrl(issueUrl);
  console.log(`Parsed Issue: ${owner}/${repo}#${issueNumber}`);

  // 2. Query the GitHub API for issue details
  const octokit = new Octokit({
    auth:
      process.env['GITHUB_TOKEN'] ||
      (() => {
        throw new Error('GITHUB_TOKEN environment variable is not set');
      })(),
  });

  console.log('Fetching issue details from GitHub...');
  const issueResponse = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
  const issue = issueResponse.data;

  const issueTitle = issue.title ?? '(no title)';
  const issueBody = issue.body ?? '(no description provided)';
  const issueState = issue.state;
  const issueLabels =
    issue.labels.map((l) => (typeof l === 'string' ? l : l.name)).join(', ') || '(none)';
  const issueAssignees = issue.assignees?.map((a) => a.login).join(', ') || '(none)';

  console.log(`Issue Title: ${issueTitle}`);
  console.log(`Issue State: ${issueState}`);
  console.log(`Issue Labels: ${issueLabels}`);
  console.log(`Issue Assignees: ${issueAssignees}`);

  // Check for existing questions section
  const hasUnanswered = hasUnansweredQuestions(issueBody);
  const answeredQuestions = parseAnsweredQuestions(issueBody);

  if (hasUnanswered) {
    console.log(
      'Issue already has unanswered questions. Please answer them before rerunning the agent.'
    );
    console.log(
      'The agent will not add duplicate questions. Answer the existing questions and rerun.'
    );
    return;
  }

  // 3. Create the sandbox
  console.log('Creating sandbox...');
  const sandbox = await DockerSandboxSandbox.create({
    kit: await getSandboxKit(),
    allowedNetworks: await getSandboxNetworkUrls(),
  });
  console.log('Sandbox created.');

  try {
    const targetDir = '/home/agent/workspace/code';
    const cloneUrl = `https://github.com/${owner}/${repo}.git`;

    console.log(`Cloning ${cloneUrl} into ${targetDir}...`);
    await cloneRepository(sandbox, cloneUrl, targetDir);
    console.log('Repository cloned successfully.');

    // Install dependencies for project context
    await installDependencies(sandbox, targetDir);

    const checkpointer = createPostgresCheckpointer(
      process.env['POSTGRES_CONNECTION_STRING'] ||
        'postgresql://langgraph:langgraph@localhost:5432/langgraph'
    );

    // 4. Create and run the deep agent for issue analysis
    const llmWithCustomURL = createSharedModel();

    const refinerAgent = createDeepAgent({
      model: llmWithCustomURL,
      memory: [`${targetDir}/AGENTS.md`],
      backend: sandbox,
      systemPrompt: issueRefinerInstructions,
      checkpointer,
      middleware: [toolReasoningMiddleware],
      // No responseFormat - we want natural language output
    });

    console.log('Invoking refiner agent for issue analysis...');

    // Build context with answered questions if any
    let answeredContext = '';
    if (answeredQuestions) {
      answeredContext = `
### Previously Answered Questions
The following questions were previously asked and have been answered by the issue author:

`;
      for (const [question, answer] of Object.entries(answeredQuestions)) {
        answeredContext += `**Q:** ${question}\n**A:** ${answer}\n\n`;
      }
      answeredContext += `Please incorporate these answers into your analysis and identify any NEW questions that remain.\n`;
    }

    // Build the agent input with issue details and project context
    const agentContext = [
      `## Issue Context`,
      ``,
      `**Issue URL:** ${issueUrl}`,
      `**Issue Title:** ${issueTitle}`,
      `**Issue State:** ${issueState}`,
      `**Issue Labels:** ${issueLabels}`,
      `**Issue Assignees:** ${issueAssignees}`,
      ``,
      `### Issue Description`,
      ``,
      issueBody,
      ``,
      answeredContext,
      `### Repository Context`,
      ``,
      `Repository: ${owner}/${repo}`,
      `Default branch: ${issue.repository?.default_branch || 'main'}`,
      ``,
      `### Task`,
      ``,
      `Analyze this GitHub issue for completeness, clarity, and actionability. Identify what information is missing or ambiguous that would prevent a developer from implementing this issue effectively.

Consider:
1. Are the requirements clear and specific?
2. Are acceptance criteria defined?
3. Are technical details specified (APIs, data models, interfaces)?
4. Are dependencies or blockers identified?
5. Is the scope well-defined?
6. Are there any project-specific conventions or patterns that should be considered?

Output your findings as a detailed natural language analysis in your FINAL message. Include all questions with sections, questions, and context explaining why each question is important.`,
    ].join('\n');

    const tracedRefinerInvoke = await traceAgent<
      { messages: { role: string; content: string }[] },
      { messages?: unknown[] }
    >('deepAgentIssueRefiner', async (args) =>
      refinerAgent.invoke(args, { configurable: { thread_id: uuidv7() } })
    );

    const refinerResult = await tracedRefinerInvoke({
      messages: [
        {
          role: 'user',
          content: agentContext,
        },
      ],
    });

    // Get the last message content from the refiner agent
    const lastMessage = refinerResult.messages?.[refinerResult.messages.length - 1] as
      { content?: string } | undefined;
    const refinerAnalysis = lastMessage?.content ?? '';

    if (!refinerAnalysis) {
      console.error('Messages from refiner agent:', refinerResult.messages);
      throw new Error('Refiner agent did not produce any output.');
    }

    console.log('Issue analysis generated. Now extracting structured questions...');

    // 5. Run the extractor agent to convert to structured output
    const questions = await extractStructuredQuestions(llmWithCustomURL, refinerAnalysis);

    // Print the structured questions to console
    console.log('\n=== ISSUE REFINEMENT QUESTIONS ===');
    console.log(JSON.stringify(questions, null, 2));
    console.log('=== END ISSUE REFINEMENT ===\n');

    if (questions.length === 0) {
      console.log('No refinement questions identified. The issue appears to be well-defined.');
      return;
    }

    // 6. Add questions to the issue
    console.log('Adding questions to GitHub issue...');
    await addQuestionsToIssue(octokit, owner, repo, issueNumber, questions);

    console.log(
      `Successfully added ${questions.length} question(s) to issue #${issueNumber} on ${owner}/${repo}.`
    );
    console.log(
      'Please answer the questions in the issue description and rerun the agent to continue refinement.'
    );
  } catch (error) {
    console.error('=== ISSUE REFINER AGENT WORKFLOW FAILED ===');
    console.error(error);
    throw error;
  } finally {
    await sandbox.close();
  }
}
