import * as z from 'zod';
import { createAgent, toolStrategy } from 'langchain';
import { createSharedModel } from '../../llm.ts';
import { traceAgent } from '../../observability.ts';
import { escapeHtml } from '../web-server/html.ts';
import { runResearchAgent } from '../research/research.ts';
import { runAgentsUpdateAgent } from '../agents-update/agents-update.ts';
import { runPrAgent } from '../pr-agent/pr-agent.ts';
import { runPrMergeMain } from '../pr-merge-main/pr-merge-main.ts';
import { runPrFixFailedActions } from '../pr-fix-failed-actions/pr-fix-failed-actions.ts';
import { runPrReviewAgent } from '../pr-review/pr-review.ts';
import { runIssueRefinerAgent } from '../issue-refiner/issue-refiner.ts';

/** Names of the agents the meta agent can route to. */
export const AGENT_NAMES = [
  'research',
  'agents-update',
  'pr-agent',
  'pr-merge-main',
  'pr-fix-failed-actions',
  'pr-review',
  'issue-refiner',
] as const;

export type AgentName = (typeof AGENT_NAMES)[number];

/** Names of the argument fields an agent invocation can carry. */
export const AGENT_ARGUMENT_NAMES = ['prompt', 'prUrl', 'command', 'issueUrl'] as const;

export type AgentArgumentName = (typeof AGENT_ARGUMENT_NAMES)[number];

/** Arguments passed to a selected agent. Only the declared fields are present. */
export type AgentArguments = Partial<Record<AgentArgumentName, string>>;

/** One argument an agent accepts. */
export interface AgentArgumentDefinition {
  name: AgentArgumentName;
  description: string;
  required: boolean;
  /** Human-readable format hint shown in error messages (e.g. a URL template). */
  format?: string;
  /** Regular expression the value must match when present. */
  pattern?: RegExp;
}

/** Everything the meta agent needs to know about a routable agent. */
export interface AgentDefinition {
  name: AgentName;
  /** Human-readable agent name used in the UI and logs, e.g. `PR review agent`. */
  title: string;
  description: string;
  arguments: AgentArgumentDefinition[];
  /** Runs the agent with the extracted arguments. */
  run: (args: AgentArguments) => Promise<unknown>;
}

const PR_URL_PATTERN = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+\/?$/;
const ISSUE_URL_PATTERN = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+\/?$/;

const PR_URL_ARGUMENT: AgentArgumentDefinition = {
  name: 'prUrl',
  description: 'Full GitHub pull request URL the agent should work on.',
  required: true,
  format: 'https://github.com/owner/repo/pull/123',
  pattern: PR_URL_PATTERN,
};

/** The agents the meta agent can route a prompt to. Order is the order shown to the LLM. */
export const AGENT_DEFINITIONS: AgentDefinition[] = [
  {
    name: 'research',
    title: 'Research agent',
    description:
      'General-purpose coding agent. Runs an arbitrary natural-language task in a sandboxed copy of the repository, commits the changes and opens a pull request. Use it for anything that is not tied to an existing pull request or issue.',
    arguments: [
      {
        name: 'prompt',
        description:
          'The full natural-language task for the research agent (what it should research or change).',
        required: true,
      },
    ],
    run: (args) => runResearchAgent(args.prompt ?? ''),
  },
  {
    name: 'agents-update',
    title: 'AGENTS.md update agent',
    description:
      'Reviews the codebase and updates the AGENTS.md documentation files when they are out of date. Takes no arguments.',
    arguments: [],
    run: () => runAgentsUpdateAgent(),
  },
  {
    name: 'pr-agent',
    title: 'PR agent',
    description:
      'Executes a user-provided command on the head branch of an existing pull request, commits and pushes the changes back to that branch.',
    arguments: [
      PR_URL_ARGUMENT,
      {
        name: 'command',
        description: 'The instruction the PR agent should carry out on the pull request branch.',
        required: true,
      },
    ],
    run: (args) => runPrAgent(args.prUrl ?? '', args.command ?? ''),
  },
  {
    name: 'pr-merge-main',
    title: 'PR merge-main agent',
    description:
      'Merges the main branch into an existing pull request branch and resolves the resulting conflicts via an agent.',
    arguments: [PR_URL_ARGUMENT],
    run: (args) => runPrMergeMain(args.prUrl ?? ''),
  },
  {
    name: 'pr-fix-failed-actions',
    title: 'PR fix-failed-actions agent',
    description:
      'Analyzes the failed GitHub Actions checks of an existing pull request and fixes the code so the checks pass.',
    arguments: [PR_URL_ARGUMENT],
    run: (args) => runPrFixFailedActions(args.prUrl ?? ''),
  },
  {
    name: 'pr-review',
    title: 'PR review agent',
    description:
      'Performs an automated code review of an existing pull request and outputs structured review comments.',
    arguments: [PR_URL_ARGUMENT],
    run: (args) => runPrReviewAgent(args.prUrl ?? ''),
  },
  {
    name: 'issue-refiner',
    title: 'Issue refiner agent',
    description:
      'Analyzes a GitHub issue and adds refinement questions to the issue body so the ticket becomes actionable.',
    arguments: [
      {
        name: 'issueUrl',
        description: 'Full GitHub issue URL to refine.',
        required: true,
        format: 'https://github.com/owner/repo/issues/123',
        pattern: ISSUE_URL_PATTERN,
      },
    ],
    run: (args) => runIssueRefinerAgent(args.issueUrl ?? ''),
  },
];

/** Looks up an agent definition by name. Throws when the name is unknown. */
export function getAgentDefinition(name: AgentName): AgentDefinition {
  const definition = AGENT_DEFINITIONS.find((candidate) => candidate.name === name);
  if (!definition) {
    throw new Error(`Unknown agent "${name}".`);
  }
  return definition;
}

/** A validated routing decision: which agent to run and with which arguments. */
export interface AgentSelection {
  agent: AgentName;
  /** Human-readable name of the selected agent, e.g. `PR review agent`. */
  title: string;
  arguments: AgentArguments;
}

/** Flat structured-output schema the selector LLM fills in. */
const selectionSchema = z.object({
  agent: z.enum(AGENT_NAMES).describe('Name of the agent that should handle the prompt.'),
  prompt: z
    .string()
    .optional()
    .describe('Task for the research agent. Only for the "research" agent, otherwise empty.'),
  prUrl: z
    .string()
    .optional()
    .describe(
      'Full GitHub pull request URL (https://github.com/owner/repo/pull/123). Required for "pr-agent", "pr-merge-main", "pr-fix-failed-actions" and "pr-review", otherwise empty.'
    ),
  command: z
    .string()
    .optional()
    .describe('Instruction for the "pr-agent" agent. Only for "pr-agent", otherwise empty.'),
  issueUrl: z
    .string()
    .optional()
    .describe(
      'Full GitHub issue URL (https://github.com/owner/repo/issues/123). Only for "issue-refiner", otherwise empty.'
    ),
});

type RawSelection = z.infer<typeof selectionSchema>;

/** Builds the selector system prompt from the agent registry. */
function buildSelectorInstructions(): string {
  const agentLines = AGENT_DEFINITIONS.map((definition) => {
    const args =
      definition.arguments.length === 0
        ? '    arguments: none'
        : [
            '    arguments:',
            ...definition.arguments.map(
              (arg) =>
                `    - ${arg.name} (${arg.required ? 'required' : 'optional'}): ${arg.description}${arg.format ? ` Format: ${arg.format}` : ''}`
            ),
          ].join('\n');
    return `- ${definition.name} (${definition.title}): ${definition.description}\n${args}`;
  }).join('\n\n');

  return `You are a routing agent. You decide which agent of this project should handle the user's request and you extract the arguments that agent needs.

Available agents:

${agentLines}

Rules:
- Choose exactly one agent from the list above.
- Fill in every required argument of the chosen agent and leave all other argument fields empty.
- Copy URLs exactly as the user wrote them. Never invent a URL: if a required URL is missing from the request, leave the field empty so the request is rejected with a message telling the user what is missing.
- For the "research" agent, put the complete task description in "prompt".
- Do not add explanations. Only return the structured object.`;
}

/**
 * Turns the selector LLM's raw structured output into a validated selection.
 * Throws a descriptive error when the agent is unknown or required arguments
 * are missing or malformed.
 */
export function parseAgentSelection(raw: RawSelection): AgentSelection {
  const definition = getAgentDefinition(raw.agent);
  const argumentsObject: AgentArguments = {};

  for (const argument of definition.arguments) {
    const value = String(raw[argument.name] ?? '').trim();
    if (!value) {
      if (argument.required) {
        throw new Error(
          `The ${definition.title} requires the "${argument.name}" argument${argument.format ? ` (${argument.format})` : ''}. Please include it in the prompt.`
        );
      }
      continue;
    }
    if (argument.pattern && !argument.pattern.test(value)) {
      throw new Error(
        `The "${argument.name}" argument for the ${definition.title} is invalid: ${value}. Expected format: ${argument.format ?? 'see agent description'}.`
      );
    }
    argumentsObject[argument.name] = value;
  }

  return { agent: definition.name, title: definition.title, arguments: argumentsObject };
}

/**
 * Asks the LLM which agent should handle `userPrompt` and with which arguments.
 *
 * @param userPrompt - The natural-language request entered by the user.
 */
export async function selectAgent(userPrompt: string): Promise<AgentSelection> {
  const model = createSharedModel();
  const selectorAgent = createAgent({
    model,
    responseFormat: toolStrategy(selectionSchema),
    systemPrompt: buildSelectorInstructions(),
  });

  const tracedInvoke = await traceAgent<
    { messages: { role: string; content: string }[] },
    { structuredResponse?: RawSelection | null; messages?: unknown[] }
  >('metaAgentSelector', async (args) => selectorAgent.invoke(args));

  const result = await tracedInvoke({
    messages: [{ role: 'user', content: userPrompt }],
  });

  if (!result.structuredResponse) {
    console.error('Messages from meta agent selector:', result.messages);
    throw new Error('The meta agent could not decide which agent to run.');
  }

  return parseAgentSelection(result.structuredResponse);
}

/** Runs the agent chosen by a selection, passing its extracted arguments. */
export async function runSelectedAgent(selection: AgentSelection): Promise<unknown> {
  const definition = getAgentDefinition(selection.agent);
  return definition.run(selection.arguments);
}

/** Formats a selection as multi-line plain text (console / CLI output). */
export function formatAgentSelection(selection: AgentSelection): string {
  const entries = Object.entries(selection.arguments).filter(([, value]) => Boolean(value));
  const args =
    entries.length === 0
      ? '  (no arguments)'
      : entries.map(([name, value]) => `  ${name}: ${value}`).join('\n');
  return `Selected agent: ${selection.title} (${selection.agent})\nArguments:\n${args}`;
}

/**
 * Renders a selection as a single-line HTML fragment for the web UI, showing
 * which agent was selected and with which arguments.
 */
export function renderAgentSelectionHtml(selection: AgentSelection): string {
  const entries = Object.entries(selection.arguments).filter(([, value]) => Boolean(value));
  const argsHtml =
    entries.length === 0
      ? '<p>Arguments: <em>none</em></p>'
      : `<p>Arguments:</p><ul>${entries
          .map(([name, value]) => `<li>${escapeHtml(name)}: ${escapeHtml(String(value))}</li>`)
          .join('')}</ul>`;
  return `<p>Selected agent: <strong>${escapeHtml(selection.title)}</strong> (${escapeHtml(selection.agent)})</p>${argsHtml}`;
}
