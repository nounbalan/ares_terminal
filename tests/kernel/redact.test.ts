import { describe, expect, it } from 'vitest';
import { isSensitiveKey, maskSecret, redactText, redactValue } from '../../src/kernel/redact.js';

describe('redactText', () => {
  it('returns empty string unchanged', () => {
    expect(redactText('')).toBe('');
  });

  it('masks URLs with embedded credentials', () => {
    const input = 'git clone https://user:secretpass@github.com/repo.git';
    const output = redactText(input);
    expect(output).toContain('***@');
    expect(output).not.toContain('secretpass');
  });

  it('masks Bearer tokens', () => {
    const input = 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature';
    const output = redactText(input);
    expect(output).toContain('Bearer ***');
  });

  it('masks GitHub PATs', () => {
    const input = 'token: ghp_1234567890abcdefghij';
    const output = redactText(input);
    expect(output).toContain('ghp_***');
  });

  it('masks AWS access keys', () => {
    const input = 'key=AKIAIOSFODNN7EXAMPLE';
    const output = redactText(input);
    expect(output).toContain('AKIA***');
  });

  it('masks OpenAI-style keys', () => {
    const input = 'OPENAI_KEY=sk-1234567890abcdefghij';
    const output = redactText(input);
    expect(output).toContain('sk-***');
  });

  it('masks JWTs', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const output = redactText(jwt);
    expect(output).toContain('eyJ***');
    expect(output).not.toContain(jwt);
  });

  it('leaves harmless text untouched', () => {
    const input = 'This is a normal log message with no secrets';
    expect(redactText(input)).toBe(input);
  });
});

describe('isSensitiveKey', () => {
  it('matches common credential key names', () => {
    expect(isSensitiveKey('apiKey')).toBe(true);
    expect(isSensitiveKey('api_key')).toBe(true);
    expect(isSensitiveKey('token')).toBe(true);
    expect(isSensitiveKey('password')).toBe(true);
    expect(isSensitiveKey('secret')).toBe(true);
    expect(isSensitiveKey('authorization')).toBe(true);
    expect(isSensitiveKey('pat')).toBe(true);
  });

  it('does not match harmless keys', () => {
    expect(isSensitiveKey('name')).toBe(false);
    expect(isSensitiveKey('model')).toBe(false);
    expect(isSensitiveKey('region')).toBe(false);
    expect(isSensitiveKey('baseUrl')).toBe(false);
  });
});

describe('maskSecret', () => {
  it('masks empty strings', () => {
    expect(maskSecret('')).toBe('(empty)');
  });

  it('masks short strings completely', () => {
    expect(maskSecret('12345678')).toBe('***');
  });

  it('preserves last 4 chars for longer strings', () => {
    expect(maskSecret('secretvalue123')).toBe('***e123');
  });
});

describe('redactValue', () => {
  it('redacts string values with patterns', () => {
    const result = redactValue('token ghp_1234567890abcdefghij');
    // The Bearer/Token pattern matches "Token <value>" and redacts it
    expect(result).toContain('***');
  });

  it('masks values for sensitive keys', () => {
    const result = redactValue({ apiKey: 'my-secret-key-value', name: 'test' }) as Record<string, unknown>;
    expect(result['apiKey']).toBe('***alue');
    expect(result['name']).toBe('test');
  });

  it('handles circular references', () => {
    const obj: Record<string, unknown> = { a: 1 };
    obj['self'] = obj;
    const result = redactValue(obj) as Record<string, unknown>;
    expect(result['self']).toBe('[Circular]');
  });

  it('handles arrays', () => {
    const result = redactValue(['ghp_1234567890abcdefghij', 'normal']);
    expect(result).toEqual(['ghp_***', 'normal']);
  });

  it('handles null and primitives', () => {
    expect(redactValue(null)).toBe(null);
    expect(redactValue(42)).toBe(42);
    expect(redactValue(true)).toBe(true);
  });
});
