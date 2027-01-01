import { describe, it, expect } from 'vitest';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { extractAiMessageTextFromChunk, formatNoChangesReport } from './no-changes-report.ts';

describe('extractAiMessageTextFromChunk', () => {
  it('returns the text of an AI message in a stream update chunk', () => {
    const chunk = {
      model_request: {
        messages: [new AIMessage('Yes — subagents solve this.')],
      },
    };

    expect(extractAiMessageTextFromChunk(chunk)).toBe('Yes — subagents solve this.');
  });

  it('ignores tool-call-only AI messages and human/tool messages', () => {
    const chunk = {
      agent: {
        messages: [
          new HumanMessage('question'),
          new AIMessage({ content: '', tool_calls: [] }),
          new ToolMessage({ content: 'tool output', tool_call_id: 'call-1' }),
        ],
      },
    };

    expect(extractAiMessageTextFromChunk(chunk)).toBeNull();
  });

  it('joins text blocks when the AI message content is an array', () => {
    const chunk = {
      model_request: {
        messages: [
          new AIMessage({
            content: [
              { type: 'text', text: 'first part' },
              { type: 'text', text: 'second part' },
            ],
          }),
        ],
      },
    };

    expect(extractAiMessageTextFromChunk(chunk)).toBe('first part\nsecond part');
  });

  it('returns the latest AI text when a chunk holds several messages', () => {
    const chunk = {
      model_request: {
        messages: [new AIMessage('older'), new AIMessage('newer')],
      },
    };

    expect(extractAiMessageTextFromChunk(chunk)).toBe('newer');
  });

  it('returns null for chunks without messages', () => {
    expect(
      extractAiMessageTextFromChunk({ 'parentNotifierMiddleware.after_agent': {} })
    ).toBeNull();
    expect(extractAiMessageTextFromChunk(undefined)).toBeNull();
    expect(extractAiMessageTextFromChunk('nope')).toBeNull();
  });
});

describe('formatNoChangesReport', () => {
  it('renders findings, what went wrong, needed data and the follow-up prompt', () => {
    const text = formatNoChangesReport({
      findings: 'deepagents exposes a subagents option.',
      whatWentWrong: 'The request was a question, so no files were changed.',
      neededData: ['package.json contents', 'the failing grep output'],
      followUpPrompt: 'Implement a code-researcher subagent.',
    });

    expect(text).toContain('=== NO CHANGES TO COMMIT ===');
    expect(text).toContain('## Findings');
    expect(text).toContain('deepagents exposes a subagents option.');
    expect(text).toContain('## What went wrong');
    expect(text).toContain('- package.json contents');
    expect(text).toContain('- the failing grep output');
    expect(text).toContain('## Suggested follow-up prompt');
    expect(text).toContain('Implement a code-researcher subagent.');
  });

  it('shows a placeholder when no data is needed', () => {
    const text = formatNoChangesReport({
      findings: 'done',
      whatWentWrong: 'nothing to change',
      neededData: [],
      followUpPrompt: 'do it',
    });

    expect(text).toContain('- (none)');
  });
});
