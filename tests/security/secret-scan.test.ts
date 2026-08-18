import { describe, expect, it } from 'vitest';
import { scanForSecrets } from '../../src/security/secret-scan.js';

describe('scanForSecrets', () => {
  it('detects AWS access key IDs', () => {
    const content = 'aws_access_key_id = AKIAIOSFODNN7EXAMPLE';
    const findings = scanForSecrets(content);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.some((f) => f.kind.includes('AWS'))).toBe(true);
  });

  it('detects GitHub tokens', () => {
    const content = 'token: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh12';
    const findings = scanForSecrets(content);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.some((f) => f.kind.includes('GitHub'))).toBe(true);
  });

  it('detects OpenAI-style keys', () => {
    const content = 'OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz123456';
    const findings = scanForSecrets(content);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.some((f) => f.kind.includes('OpenAI'))).toBe(true);
  });

  it('detects private key blocks', () => {
    const content = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAI...';
    const findings = scanForSecrets(content);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.some((f) => f.kind.includes('private key'))).toBe(true);
  });

  it('detects credentials in URLs', () => {
    const content = 'url = https://user:realp4ssw0rd!@host.com/path';
    const findings = scanForSecrets(content);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.some((f) => f.kind.includes('URL'))).toBe(true);
  });

  it('ignores placeholder values', () => {
    const content = 'api_key = "changeme"\npassword = "your-password-here"';
    const findings = scanForSecrets(content);
    expect(findings).toHaveLength(0);
  });

  it('ignores exempt paths', () => {
    const content = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh12';
    const findings = scanForSecrets(content, 'node_modules/package/file.js');
    expect(findings).toHaveLength(0);
  });

  it('caps findings at 20', () => {
    const line = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh';
    // Generate 25 unique tokens
    const content = Array.from({ length: 25 }, (_, i) =>
      `${line}${String(i).padStart(2, '0')}`
    ).join('\n');
    const findings = scanForSecrets(content);
    expect(findings.length).toBeLessThanOrEqual(20);
  });

  it('returns line numbers', () => {
    const content = 'line one\nline two\nghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh12\nline four';
    const findings = scanForSecrets(content);
    expect(findings[0]?.line).toBe(3);
  });

  it('returns redacted excerpts', () => {
    const content = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh12';
    const findings = scanForSecrets(content);
    expect(findings[0]?.excerpt).toContain('…');
    expect(findings[0]?.excerpt.length).toBeLessThan(content.length);
  });
});
