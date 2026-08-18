import { describe, expect, it } from 'vitest';
import {
  AresError,
  abortedError,
  configError,
  formatUserError,
  invalidArgument,
  pathEscapeError,
  providerError,
  toAresError,
  toolError,
} from '../../src/kernel/errors.js';

describe('AresError', () => {
  it('carries all metadata', () => {
    const error = new AresError('something broke', {
      code: 'INTERNAL',
      hint: 'try again',
      retryable: true,
      context: { extra: 42 },
    });
    expect(error.message).toBe('something broke');
    expect(error.code).toBe('INTERNAL');
    expect(error.hint).toBe('try again');
    expect(error.retryable).toBe(true);
    expect(error.context).toEqual({ extra: 42 });
    expect(error.name).toBe('AresError');
  });

  it('defaults retryable to false', () => {
    const error = new AresError('x', { code: 'INTERNAL' });
    expect(error.retryable).toBe(false);
  });

  it('preserves cause via standard Error chain', () => {
    const cause = new Error('root');
    const error = new AresError('wrapper', { code: 'INTERNAL', cause });
    expect(error.cause).toBe(cause);
  });
});

describe('factory helpers', () => {
  it('configError', () => {
    const error = configError('bad config', 'fix it');
    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.hint).toBe('fix it');
  });

  it('invalidArgument', () => {
    const error = invalidArgument('bad arg');
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('providerError', () => {
    const error = providerError('timeout', 'PROVIDER_TIMEOUT', { retryable: true });
    expect(error.code).toBe('PROVIDER_TIMEOUT');
    expect(error.retryable).toBe(true);
  });

  it('toolError', () => {
    const error = toolError('failed');
    expect(error.code).toBe('TOOL_FAILED');
  });

  it('pathEscapeError includes path and root', () => {
    const error = pathEscapeError('/etc/passwd', '/home/user/project');
    expect(error.code).toBe('PATH_ESCAPE');
    expect(error.hint).toContain('/home/user/project');
    expect(error.context).toMatchObject({ attempted: '/etc/passwd', root: '/home/user/project' });
  });

  it('abortedError', () => {
    const error = abortedError('Test');
    expect(error.code).toBe('AGENT_ABORTED');
    expect(error.message).toContain('Test');
  });
});

describe('toAresError', () => {
  it('passes through AresError unchanged', () => {
    const original = configError('x');
    expect(toAresError(original)).toBe(original);
  });

  it('wraps a plain Error', () => {
    const original = new Error('boom');
    const wrapped = toAresError(original);
    expect(wrapped).toBeInstanceOf(AresError);
    expect(wrapped.message).toBe('boom');
    expect(wrapped.code).toBe('INTERNAL');
  });

  it('converts AbortError to PROVIDER_TIMEOUT', () => {
    const original = new Error('aborted');
    original.name = 'AbortError';
    const wrapped = toAresError(original);
    expect(wrapped.code).toBe('PROVIDER_TIMEOUT');
    expect(wrapped.retryable).toBe(true);
  });

  it('wraps a string', () => {
    const wrapped = toAresError('something');
    expect(wrapped.message).toBe('something');
    expect(wrapped.code).toBe('INTERNAL');
  });

  it('uses fallback code', () => {
    const wrapped = toAresError(new Error('x'), 'TOOL_FAILED');
    expect(wrapped.code).toBe('TOOL_FAILED');
  });
});

describe('formatUserError', () => {
  it('renders message and hint', () => {
    const error = configError('bad', 'fix it');
    const output = formatUserError(error);
    expect(output).toContain('bad');
    expect(output).toContain('fix it');
  });

  it('includes code and cause in debug mode', () => {
    const cause = new Error('root');
    const error = new AresError('wrapper', { code: 'INTERNAL', cause });
    const output = formatUserError(error, { debug: true });
    expect(output).toContain('code: INTERNAL');
    expect(output).toContain('root');
  });

  it('does not include debug info by default', () => {
    const error = new AresError('wrapper', { code: 'INTERNAL' });
    const output = formatUserError(error);
    expect(output).not.toContain('code:');
  });

  it('handles non-Error thrown values', () => {
    const output = formatUserError(42);
    expect(output).toContain('42');
  });
});
