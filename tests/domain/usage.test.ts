import { describe, expect, it } from 'vitest';
import {
  EMPTY_USAGE,
  TokenAccount,
  addUsage,
  estimateCost,
  estimateTokens,
  formatTokens,
  pricingFor,
} from '../../src/domain/usage.js';

describe('addUsage', () => {
  it('adds token counts', () => {
    const a = { inputTokens: 100, outputTokens: 50 };
    const b = { inputTokens: 200, outputTokens: 75, cacheReadTokens: 30 };
    const result = addUsage(a, b);
    expect(result.inputTokens).toBe(300);
    expect(result.outputTokens).toBe(125);
    expect(result.cacheReadTokens).toBe(30);
  });

  it('omits cacheReadTokens when zero', () => {
    const result = addUsage(EMPTY_USAGE, { inputTokens: 10, outputTokens: 5 });
    expect(result.cacheReadTokens).toBeUndefined();
  });
});

describe('formatTokens', () => {
  it('formats small numbers as-is', () => {
    expect(formatTokens(500)).toBe('500');
  });

  it('formats thousands with k suffix', () => {
    expect(formatTokens(1500)).toBe('1.5k');
    expect(formatTokens(12400)).toBe('12k');
  });

  it('formats millions with M suffix', () => {
    expect(formatTokens(1_500_000)).toBe('1.5M');
  });
});

describe('estimateTokens', () => {
  it('estimates based on character count', () => {
    expect(estimateTokens(360)).toBe(100);
  });
});

describe('pricingFor', () => {
  it('finds Claude Sonnet pricing', () => {
    const pricing = pricingFor('us.anthropic.claude-sonnet-4-20250514-v1:0');
    expect(pricing).toBeDefined();
    expect(pricing?.inputPerMTok).toBe(3);
  });

  it('finds Claude Haiku pricing', () => {
    const pricing = pricingFor('claude-3-5-haiku');
    expect(pricing).toBeDefined();
    expect(pricing?.inputPerMTok).toBe(0.8);
  });

  it('returns undefined for unknown models', () => {
    expect(pricingFor('unknown-model-xyz')).toBeUndefined();
  });
});

describe('estimateCost', () => {
  it('returns a number for known models', () => {
    const cost = estimateCost('claude-sonnet-4', { inputTokens: 1_000_000, outputTokens: 500_000 });
    expect(cost).toBeDefined();
    expect(cost).toBeCloseTo(3 + 7.5, 1);
  });

  it('returns undefined for unknown models', () => {
    expect(estimateCost('unknown', { inputTokens: 100, outputTokens: 50 })).toBeUndefined();
  });
});

describe('TokenAccount', () => {
  it('starts empty', () => {
    const account = new TokenAccount();
    expect(account.total).toEqual(EMPTY_USAGE);
    expect(account.turns).toHaveLength(0);
    expect(account.lastPromptTokens).toBe(0);
  });

  it('accumulates usage across turns', () => {
    const account = new TokenAccount();
    account.record({ inputTokens: 100, outputTokens: 50 }, true);
    account.record({ inputTokens: 200, outputTokens: 75 }, true);
    expect(account.total.inputTokens).toBe(300);
    expect(account.total.outputTokens).toBe(125);
    expect(account.turns).toHaveLength(2);
  });

  it('tracks last prompt tokens', () => {
    const account = new TokenAccount();
    account.record({ inputTokens: 500, outputTokens: 50 }, true);
    expect(account.lastPromptTokens).toBe(500);
  });

  it('reports measured status', () => {
    const account = new TokenAccount();
    account.record({ inputTokens: 100, outputTokens: 50 }, true);
    expect(account.fullyMeasured).toBe(true);
    account.record({ inputTokens: 100, outputTokens: 50 }, false);
    expect(account.fullyMeasured).toBe(false);
  });

  it('resets cleanly', () => {
    const account = new TokenAccount();
    account.record({ inputTokens: 100, outputTokens: 50 }, true);
    account.reset();
    expect(account.total).toEqual(EMPTY_USAGE);
    expect(account.turns).toHaveLength(0);
  });
});
