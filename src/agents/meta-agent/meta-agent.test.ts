import { describe, it, expect } from 'vitest';
import {
  AGENT_DEFINITIONS,
  AGENT_NAMES,
  formatAgentSelection,
  getAgentDefinition,
  parseAgentSelection,
  renderAgentSelectionHtml,
  type AgentSelection,
} from './meta-agent.ts';

const prUrl = 'https://github.com/andrzejressel/ai-factory-ts/pull/12';
const issueUrl = 'https://github.com/andrzejressel/ai-factory-ts/issues/7';

describe('AGENT_DEFINITIONS', () => {
  it('covers every agent exposed by the web server', () => {
    expect(AGENT_DEFINITIONS.map((definition) => definition.name)).toEqual([...AGENT_NAMES]);
  });

  it('declares a runner for every agent', () => {
    for (const definition of AGENT_DEFINITIONS) {
      expect(typeof definition.run).toBe('function');
      expect(definition.title.length).toBeGreaterThan(0);
      expect(definition.description.length).toBeGreaterThan(0);
    }
  });

  it('throws for an unknown agent name', () => {
    expect(() => getAgentDefinition('nope' as never)).toThrow(/Unknown agent/);
  });
});

describe('parseAgentSelection', () => {
  it('keeps only the arguments of the selected agent', () => {
    const selection = parseAgentSelection({
      agent: 'research',
      prompt: '  Add a README section about the meta agent  ',
      prUrl,
      command: 'ignored',
    });

    expect(selection).toEqual({
      agent: 'research',
      title: 'Research agent',
      arguments: { prompt: 'Add a README section about the meta agent' },
    });
  });

  it('supports agents without arguments', () => {
    const selection = parseAgentSelection({ agent: 'agents-update', prompt: 'ignored' });

    expect(selection.arguments).toEqual({});
  });

  it('accepts a PR URL and command for the PR agent', () => {
    const selection = parseAgentSelection({ agent: 'pr-agent', prUrl, command: 'Fix the typo' });

    expect(selection.arguments).toEqual({ prUrl, command: 'Fix the typo' });
  });

  it('accepts an issue URL for the issue refiner', () => {
    const selection = parseAgentSelection({ agent: 'issue-refiner', issueUrl });

    expect(selection.arguments).toEqual({ issueUrl });
  });

  it('rejects a missing required argument', () => {
    expect(() => parseAgentSelection({ agent: 'pr-review' })).toThrow(
      /PR review agent requires the "prUrl" argument/
    );
  });

  it('rejects a malformed PR URL', () => {
    expect(() => parseAgentSelection({ agent: 'pr-merge-main', prUrl: 'not-a-url' })).toThrow(
      /is invalid: not-a-url/
    );
  });

  it('rejects a malformed issue URL', () => {
    expect(() =>
      parseAgentSelection({ agent: 'issue-refiner', issueUrl: 'https://github.com/o/r/pull/1' })
    ).toThrow(/Expected format: https:\/\/github\.com\/owner\/repo\/issues\/123/);
  });
});

describe('formatAgentSelection', () => {
  it('lists the selected agent and its arguments', () => {
    const selection: AgentSelection = {
      agent: 'pr-agent',
      title: 'PR agent',
      arguments: { prUrl, command: 'Fix the typo' },
    };

    expect(formatAgentSelection(selection)).toBe(
      `Selected agent: PR agent (pr-agent)\nArguments:\n  prUrl: ${prUrl}\n  command: Fix the typo`
    );
  });

  it('says so when the agent takes no arguments', () => {
    const selection: AgentSelection = {
      agent: 'agents-update',
      title: 'AGENTS.md update agent',
      arguments: {},
    };

    expect(formatAgentSelection(selection)).toContain('(no arguments)');
  });
});

describe('renderAgentSelectionHtml', () => {
  it('renders the agent and its arguments on a single line', () => {
    const html = renderAgentSelectionHtml({
      agent: 'research',
      title: 'Research agent',
      arguments: { prompt: 'Do the thing' },
    });

    expect(html).not.toContain('\n');
    expect(html).toContain('<strong>Research agent</strong>');
    expect(html).toContain('(research)');
    expect(html).toContain('<li>prompt: Do the thing</li>');
  });

  it('renders "none" for agents without arguments', () => {
    const html = renderAgentSelectionHtml({
      agent: 'agents-update',
      title: 'AGENTS.md update agent',
      arguments: {},
    });

    expect(html).toContain('<em>none</em>');
  });

  it('escapes HTML in the argument values', () => {
    const html = renderAgentSelectionHtml({
      agent: 'research',
      title: 'Research agent',
      arguments: { prompt: '<script>alert("x")</script>' },
    });

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  });
});
