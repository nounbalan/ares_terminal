/**
 * Token accounting and cost estimation.
 *
 * Cost is a per-model table with an explicit "unknown" state. The previous
 * implementation hardcoded Claude Sonnet prices as module constants in the UI
 * and applied them to any provider named `bedrock` or `public`, so switching to
 * Haiku or Opus silently reported the wrong figure, and running Ollama showed
 * `$0.0000` as if it were a measured value.
 */

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Tokens served from the provider's prompt cache, when reported. */
  readonly cacheReadTokens?: number;
}

export const EMPTY_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0 };

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const cacheRead = (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
  };
}

export interface ModelPricing {
  /** USD per million input tokens. */
  readonly inputPerMTok: number;
  /** USD per million output tokens. */
  readonly outputPerMTok: number;
}

/**
 * Published list prices, keyed by a substring of the model id. Ordered
 * most-specific-first because lookup is a prefix/substring scan.
 *
 * These are estimates for operator awareness, not billing. `estimateCost`
 * returns `undefined` for anything not listed rather than guessing.
 */
const PRICING: ReadonlyArray<readonly [pattern: string, pricing: ModelPricing]> = [
  ['claude-opus-4', { inputPerMTok: 15, outputPerMTok: 75 }],
  ['claude-sonnet-4', { inputPerMTok: 3, outputPerMTok: 15 }],
  ['claude-3-7-sonnet', { inputPerMTok: 3, outputPerMTok: 15 }],
  ['claude-3-5-sonnet', { inputPerMTok: 3, outputPerMTok: 15 }],
  ['claude-3-5-haiku', { inputPerMTok: 0.8, outputPerMTok: 4 }],
  ['claude-3-haiku', { inputPerMTok: 0.25, outputPerMTok: 1.25 }],
  ['claude-3-opus', { inputPerMTok: 15, outputPerMTok: 75 }],
  ['nova-pro', { inputPerMTok: 0.8, outputPerMTok: 3.2 }],
  ['nova-lite', { inputPerMTok: 0.06, outputPerMTok: 0.24 }],
  ['nova-micro', { inputPerMTok: 0.035, outputPerMTok: 0.14 }],
  ['llama3-3-70b', { inputPerMTok: 0.72, outputPerMTok: 0.72 }],
  ['mistral-large', { inputPerMTok: 2, outputPerMTok: 6 }],
];

export function pricingFor(modelId: string): ModelPricing | undefined {
  const needle = modelId.toLowerCase();
  for (const [pattern, pricing] of PRICING) {
    if (needle.includes(pattern)) return pricing;
  }
  return undefined;
}

/** USD estimate, or `undefined` when the model has no published price here. */
export function estimateCost(modelId: string, usage: TokenUsage): number | undefined {
  const pricing = pricingFor(modelId);
  if (!pricing) return undefined;
  return (
    (usage.inputTokens / 1_000_000) * pricing.inputPerMTok +
    (usage.outputTokens / 1_000_000) * pricing.outputPerMTok
  );
}

/**
 * Character-per-token ratio used when a provider reports no usage.
 *
 * 3.6 rather than the previous 4.0: code and JSON tokenise more densely than
 * prose, and this estimate mostly runs over tool inputs and source files. It is
 * always an estimate — `TokenAccount` tracks whether real counts arrived.
 */
export const CHARS_PER_TOKEN = 3.6;

export function estimateTokens(characters: number): number {
  return Math.ceil(characters / CHARS_PER_TOKEN);
}

/** Compact formatting: 940 → "940", 12_400 → "12.4k", 1_500_000 → "1.5M". */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) {
    const thousands = count / 1000;
    return `${thousands < 10 ? thousands.toFixed(1) : Math.round(thousands)}k`;
  }
  return `${(count / 1_000_000).toFixed(1)}M`;
}

export interface TurnUsage extends TokenUsage {
  /** True when these numbers came from the provider, not an estimate. */
  readonly measured: boolean;
}

/** Running session totals plus per-turn history for the `/usage` report. */
export class TokenAccount {
  #turns: TurnUsage[] = [];
  #total: TokenUsage = EMPTY_USAGE;
  #lastPromptTokens = 0;

  record(usage: TokenUsage, measured: boolean): void {
    this.#turns.push({ ...usage, measured });
    this.#total = addUsage(this.#total, usage);
    if (usage.inputTokens > 0) this.#lastPromptTokens = usage.inputTokens;
  }

  get turns(): readonly TurnUsage[] {
    return this.#turns;
  }

  get total(): TokenUsage {
    return this.#total;
  }

  /** Size of the most recent prompt — drives the context-fill indicator. */
  get lastPromptTokens(): number {
    return this.#lastPromptTokens;
  }

  /** False when any recorded turn was an estimate, so the UI can say so. */
  get fullyMeasured(): boolean {
    return this.#turns.length > 0 && this.#turns.every((turn) => turn.measured);
  }

  reset(): void {
    this.#turns = [];
    this.#total = EMPTY_USAGE;
    this.#lastPromptTokens = 0;
  }
}
