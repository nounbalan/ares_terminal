import { describe, expect, it } from 'vitest';
import {
  assistantMessage,
  checkWellFormed,
  isText,
  isToolResult,
  isToolUse,
  messageSize,
  messageText,
  repairTranscript,
  text,
  toolResult,
  toolUse,
  toolUses,
  userMessage,
  userText,
} from '../../src/domain/message.js';

describe('constructors', () => {
  it('userText creates a user message with a text block', () => {
    const msg = userText('hello');
    expect(msg.role).toBe('user');
    expect(msg.content).toHaveLength(1);
    expect(msg.content[0]).toEqual({ type: 'text', text: 'hello' });
  });

  it('assistantMessage wraps content blocks', () => {
    const msg = assistantMessage([text('hi'), toolUse('id1', 'read_file', { path: 'x' })]);
    expect(msg.role).toBe('assistant');
    expect(msg.content).toHaveLength(2);
  });

  it('userMessage accepts variadic blocks', () => {
    const msg = userMessage(text('a'), toolResult('id1', 'read_file', 'content'));
    expect(msg.content).toHaveLength(2);
  });
});

describe('predicates', () => {
  it('isText identifies text blocks', () => {
    expect(isText(text('hello'))).toBe(true);
    expect(isText(toolUse('id1', 'read_file', {}))).toBe(false);
  });

  it('isToolUse identifies tool_use blocks', () => {
    expect(isToolUse(toolUse('id1', 'read_file', {}))).toBe(true);
    expect(isToolUse(text('hello'))).toBe(false);
  });

  it('isToolResult identifies tool_result blocks', () => {
    expect(isToolResult(toolResult('id1', 'read_file', 'ok'))).toBe(true);
    expect(isToolResult(text('hello'))).toBe(false);
  });
});

describe('accessors', () => {
  it('messageText concatenates text blocks', () => {
    const msg = assistantMessage([text('hello '), toolUse('id', 'x', {}), text('world')]);
    expect(messageText(msg)).toBe('hello world');
  });

  it('toolUses extracts tool_use blocks', () => {
    const msg = assistantMessage([text('hi'), toolUse('a', 'read', {}), toolUse('b', 'write', {})]);
    expect(toolUses(msg)).toHaveLength(2);
  });

  it('messageSize estimates character count', () => {
    const msg = userText('hello world');
    expect(messageSize(msg)).toBeGreaterThan(0);
  });
});

describe('checkWellFormed', () => {
  it('returns empty for a valid transcript', () => {
    const messages = [
      userText('hi'),
      assistantMessage([text('ok'), toolUse('call1', 'read_file', { path: 'x' })]),
      userMessage(toolResult('call1', 'read_file', 'content')),
    ];
    expect(checkWellFormed(messages)).toHaveLength(0);
  });

  it('detects orphan tool_result', () => {
    const messages = [
      userText('hi'),
      userMessage(toolResult('missing_id', 'read_file', 'content')),
    ];
    const issues = checkWellFormed(messages);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]?.problem).toContain('unknown tool_use id');
  });

  it('detects unanswered tool_use', () => {
    const messages = [
      userText('hi'),
      assistantMessage([toolUse('call1', 'read_file', { path: 'x' })]),
    ];
    const issues = checkWellFormed(messages);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]?.problem).toContain('no matching tool_result');
  });
});

describe('repairTranscript', () => {
  it('passes a valid transcript through unchanged', () => {
    const messages = [
      userText('hi'),
      assistantMessage([text('ok'), toolUse('call1', 'read_file', { path: 'x' })]),
      userMessage(toolResult('call1', 'read_file', 'content')),
    ];
    const repaired = repairTranscript(messages);
    expect(repaired).toHaveLength(3);
  });

  it('synthesises results for unanswered tool calls', () => {
    const messages = [
      userText('hi'),
      assistantMessage([toolUse('call1', 'read_file', { path: 'x' })]),
    ];
    const repaired = repairTranscript(messages);
    expect(repaired.length).toBeGreaterThan(2);
    const lastMsg = repaired[repaired.length - 1];
    expect(lastMsg?.content.some((b) => isToolResult(b) && b.toolUseId === 'call1')).toBe(true);
  });

  it('drops orphan tool results', () => {
    const messages = [
      userText('hi'),
      userMessage(toolResult('orphan', 'read_file', 'content')),
    ];
    const repaired = repairTranscript(messages);
    const hasOrphan = repaired.some((msg) =>
      msg.content.some((b) => isToolResult(b) && b.toolUseId === 'orphan'),
    );
    expect(hasOrphan).toBe(false);
  });
});
