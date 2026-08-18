#!/usr/bin/env node
import { BedrockClient, ListFoundationModelsCommand, ListInferenceProfilesCommand } from '@aws-sdk/client-bedrock';
import chalk, { Chalk } from 'chalk';
import { Command, CommanderError } from 'commander';
import { join, relative, resolve, isAbsolute, sep, dirname } from 'node:path';
import { stat, access, constants, rm, readFile, mkdir, readdir, realpath, writeFile, appendFile, unlink, rename, open } from 'node:fs/promises';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { homedir } from 'node:os';
import { BedrockRuntimeClient, ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { glob } from 'glob';
import { render, useApp, useInput, Box, Static, Text } from 'ink';
import React7, { useState, useEffect, useCallback, useMemo } from 'react';
import TextInput2 from 'ink-text-input';
import { jsxs, jsx, Fragment } from 'react/jsx-runtime';
import { promisify } from 'node:util';

var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
async function listBedrockModels(options) {
  const client = new BedrockClient({
    region: options.region,
    ...options.profile !== void 0 ? { profile: options.profile } : {}
  });
  const models2 = [];
  try {
    const response = await client.send(new ListFoundationModelsCommand({}));
    const foundations = response.modelSummaries ?? [];
    for (const model of foundations) {
      if (!supportsConverseStream(model)) continue;
      models2.push({
        modelId: model.modelId ?? "",
        name: model.modelName ?? model.modelId ?? "unknown",
        provider: model.providerName ?? "unknown",
        supportsConverse: true,
        kind: "foundation"
      });
    }
  } catch (error) {
    options.logger.debug("Could not list foundation models.", { error });
  }
  try {
    const response = await client.send(new ListInferenceProfilesCommand({}));
    const profiles = response.inferenceProfileSummaries ?? [];
    for (const profile of profiles) {
      if (profile.status !== "ACTIVE") continue;
      models2.push({
        modelId: profile.inferenceProfileId ?? "",
        name: profile.inferenceProfileName ?? profile.inferenceProfileId ?? "unknown",
        provider: extractProvider(profile.inferenceProfileId ?? ""),
        supportsConverse: true,
        kind: "inference-profile"
      });
    }
  } catch (error) {
    options.logger.debug("Could not list inference profiles.", { error });
  }
  return models2.filter((m) => m.modelId !== "").sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "inference-profile" ? -1 : 1;
    if (a.provider !== b.provider) return a.provider.localeCompare(b.provider);
    return a.name.localeCompare(b.name);
  });
}
function supportsConverseStream(model) {
  const streaming = model.responseStreamingSupported ?? false;
  const modes = model.inferenceTypesSupported ?? [];
  return streaming && modes.includes("ON_DEMAND");
}
function extractProvider(profileId) {
  const parts = profileId.split(".");
  if (parts.length >= 2) return parts[1] ?? "unknown";
  if (profileId.includes("anthropic")) return "anthropic";
  if (profileId.includes("meta")) return "meta";
  if (profileId.includes("amazon")) return "amazon";
  if (profileId.includes("mistral")) return "mistral";
  if (profileId.includes("cohere")) return "cohere";
  return "unknown";
}
function contextWindowForModel(modelId) {
  const id = modelId.toLowerCase();
  if (id.includes("claude-opus-4") || id.includes("claude-sonnet-4")) return 2e5;
  if (id.includes("claude-3-7-sonnet")) return 2e5;
  if (id.includes("claude-3-5-sonnet")) return 2e5;
  if (id.includes("claude-3-5-haiku")) return 2e5;
  if (id.includes("claude-3-haiku")) return 2e5;
  if (id.includes("claude-3-opus")) return 2e5;
  if (id.includes("nova-pro")) return 3e5;
  if (id.includes("nova-lite")) return 3e5;
  if (id.includes("nova-micro")) return 128e3;
  if (id.includes("llama3")) return 128e3;
  if (id.includes("mistral-large")) return 128e3;
  return 2e5;
}
var init_bedrock_models = __esm({
  "src/llm/providers/bedrock-models.ts"() {
  }
});
function resolveColorEnabled(mode, stream = process.stdout) {
  if (process.env["NO_COLOR"] !== void 0) return false;
  if (mode === "never") return false;
  if (mode === "always") return true;
  if (process.env["FORCE_COLOR"] !== void 0 && process.env["FORCE_COLOR"] !== "0") return true;
  return stream.isTTY === true;
}
function createPalette(enabled) {
  const c = new Chalk({ level: enabled ? chalk.level > 0 ? chalk.level : 3 : 0 });
  return {
    brand: c.hex(BRAND),
    brandBright: c.hex(BRAND_BRIGHT),
    success: c.green,
    error: c.red,
    warning: c.yellow,
    info: c.hex(BRAND),
    dim: c.dim,
    bold: c.bold,
    code: c.hex(BRAND_BRIGHT),
    heading: c.bold.underline,
    diffAdd: c.green,
    diffRemove: c.red
  };
}
function terminalWidth() {
  const columns = process.stdout.columns;
  if (typeof columns !== "number" || Number.isNaN(columns)) return 80;
  return Math.max(40, Math.min(columns, 200));
}
var BRAND, BRAND_BRIGHT, SYMBOLS;
var init_theme = __esm({
  "src/cli/render/theme.ts"() {
    BRAND = "#e63946";
    BRAND_BRIGHT = "#ff6b6b";
    SYMBOLS = {
      bullet: "\u25CF",
      // ●
      check: "\u2714",
      // ✔
      cross: "\u2718",
      // ✘
      pending: "\u25CB",
      // ○
      warning: "\u26A0",
      // ⚠
      arrow: "\u203A",
      // ›
      spinner: ["\u25D0", "\u25D3", "\u25D1", "\u25D2"],
      // ◐◓◑◒
      working: ["\u2736", "\u2738", "\u273A", "\u2737"]
      // ✶✸✺✷
    };
  }
});

// src/cli/commands/models.ts
var models_exports = {};
__export(models_exports, {
  modelsCommand: () => modelsCommand
});
async function modelsCommand(app) {
  const config = await app.config.load();
  const palette = createPalette(resolveColorEnabled(config.ui.color));
  const out = (text2) => {
    process.stdout.write(`${text2}
`);
  };
  if (config.provider !== "bedrock") {
    out(
      `${palette.warning(SYMBOLS.warning)} The active provider is "${config.provider}", not bedrock.
  Set it with: ares config set provider bedrock
  Or: export ARES_CODE_USE_BEDROCK=1`
    );
    out("");
    out("Listing Bedrock models anyway\u2026");
    out("");
  }
  const region = config.bedrock.region;
  out(`${palette.dim(`Region: ${region}`)}`);
  out(`${palette.dim(`Current model: ${config.bedrock.model}`)}`);
  out("");
  try {
    const models2 = await listBedrockModels({
      region,
      profile: config.bedrock.profile,
      logger: app.logger
    });
    if (models2.length === 0) {
      out(
        `${palette.error(SYMBOLS.cross)} No models available.
  Check your AWS credentials and model access in the Bedrock console.
  Verify: aws bedrock list-foundation-models --region ${region}`
      );
      return 1;
    }
    const grouped = /* @__PURE__ */ new Map();
    for (const model of models2) {
      const bucket = grouped.get(model.provider) ?? [];
      bucket.push(model);
      grouped.set(model.provider, bucket);
    }
    out(`${palette.success(SYMBOLS.check)} ${models2.length} model(s) available:
`);
    for (const [provider2, providerModels] of grouped) {
      out(palette.bold(`  ${provider2}`));
      for (const model of providerModels) {
        const tag = model.kind === "inference-profile" ? palette.dim(" [cross-region]") : "";
        const current = model.modelId === config.bedrock.model ? palette.success(" \u2190 current") : "";
        out(`    ${model.modelId}${tag}${current}`);
        if (model.name !== model.modelId) {
          out(`      ${palette.dim(model.name)}`);
        }
      }
      out("");
    }
    out(palette.dim("Set a model:"));
    out(palette.dim("  ares config set bedrock.model <model-id>"));
    out("");
    out(palette.dim("Or with environment:"));
    out(palette.dim("  export ARES_CODE_USE_BEDROCK=1"));
    out(palette.dim("  export AWS_REGION=us-east-1"));
    out(palette.dim('  export AWS_ACCESS_KEY_ID="..."'));
    out(palette.dim('  export AWS_SECRET_ACCESS_KEY="..."'));
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    out(`${palette.error(SYMBOLS.cross)} Failed to list models: ${message}`);
    out(palette.dim("  Check your AWS credentials are valid:"));
    out(palette.dim("    aws sts get-caller-identity"));
    return 1;
  }
}
var init_models = __esm({
  "src/cli/commands/models.ts"() {
    init_bedrock_models();
    init_theme();
  }
});

// src/kernel/errors.ts
var AresError = class extends Error {
  code;
  hint;
  retryable;
  context;
  constructor(message, options) {
    super(message, options.cause !== void 0 ? { cause: options.cause } : void 0);
    this.name = "AresError";
    this.code = options.code;
    this.hint = options.hint;
    this.retryable = options.retryable ?? false;
    this.context = options.context ?? {};
  }
};
var configError = (message, hint, cause) => new AresError(message, { code: "CONFIG_INVALID", hint, cause });
var invalidArgument = (message, hint) => new AresError(message, { code: "INVALID_ARGUMENT", hint });
var providerError = (message, code, options = {}) => new AresError(message, { ...options, code });
var pathEscapeError = (attempted, root) => new AresError(`Path resolves outside the workspace: ${attempted}`, {
  code: "PATH_ESCAPE",
  hint: `Paths must stay inside ${root}. Use an explicit absolute path inside the workspace, or start ARES from the directory you want to work in.`,
  context: { attempted, root }
});
var abortedError = (what = "Operation") => new AresError(`${what} was interrupted.`, { code: "AGENT_ABORTED" });
function toAresError(thrown, fallbackCode = "INTERNAL") {
  if (thrown instanceof AresError) return thrown;
  if (thrown instanceof Error) {
    if (thrown.name === "AbortError" || thrown.name === "TimeoutError") {
      return new AresError("The operation timed out or was cancelled.", {
        code: "PROVIDER_TIMEOUT",
        cause: thrown,
        retryable: true
      });
    }
    return new AresError(thrown.message || String(thrown), { code: fallbackCode, cause: thrown });
  }
  return new AresError(String(thrown), { code: fallbackCode, cause: thrown });
}
function formatUserError(thrown, opts = {}) {
  const error = toAresError(thrown);
  const lines = [error.message];
  if (error.hint) lines.push(error.hint);
  if (opts.debug) {
    lines.push(`code: ${error.code}`);
    for (const link of causeChain(error)) lines.push(`caused by: ${link}`);
    if (error.stack) lines.push(error.stack);
  }
  return lines.join("\n");
}
function causeChain(error, depth = 0) {
  if (depth > 5) return [];
  const cause = error.cause;
  if (cause === void 0 || cause === null) return [];
  const message = cause instanceof Error ? cause.message : String(cause);
  const rest = cause instanceof Error ? causeChain(cause, depth + 1) : [];
  return [message, ...rest];
}

// src/domain/message.ts
var text = (value) => ({ type: "text", text: value });
var toolUse = (id, name, input) => ({ type: "tool_use", id, name, input });
var toolResult = (toolUseId, toolName, content, isError = false) => ({ type: "tool_result", toolUseId, toolName, content, isError });
var userMessage = (...content) => ({ role: "user", content });
var userText = (value) => userMessage(text(value));
var assistantMessage = (content) => ({
  role: "assistant",
  content
});
var isText = (block) => block.type === "text";
var isToolUse = (block) => block.type === "tool_use";
var isToolResult = (block) => block.type === "tool_result";
function messageSize(message) {
  let total = 0;
  for (const block of message.content) {
    total += blockSize(block);
  }
  return total;
}
function blockSize(block) {
  switch (block.type) {
    case "text":
      return block.text.length;
    case "tool_result":
      return block.content.length;
    case "tool_use":
      return safeJsonLength(block.input) + block.name.length;
  }
}
function safeJsonLength(value) {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}
function repairTranscript(messages) {
  const answered = /* @__PURE__ */ new Set();
  const emitted = /* @__PURE__ */ new Set();
  for (const message of messages) {
    for (const block of message.content) {
      if (isToolUse(block)) emitted.add(block.id);
      else if (isToolResult(block)) answered.add(block.toolUseId);
    }
  }
  const output = [];
  for (const message of messages) {
    const kept = message.content.filter(
      (block) => !isToolResult(block) || emitted.has(block.toolUseId)
    );
    const unanswered = message.role === "assistant" ? message.content.filter(isToolUse).filter((block) => !answered.has(block.id)) : [];
    if (kept.length > 0) output.push({ role: message.role, content: kept });
    if (unanswered.length > 0) {
      output.push(
        userMessage(
          ...unanswered.map(
            (block) => toolResult(
              block.id,
              block.name,
              "Tool did not run: the previous session ended before this call completed.",
              true
            )
          )
        )
      );
      for (const block of unanswered) answered.add(block.id);
    }
  }
  return output;
}

// src/domain/usage.ts
var EMPTY_USAGE = { inputTokens: 0, outputTokens: 0 };
function addUsage(a, b) {
  const cacheRead = (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}
  };
}
var PRICING = [
  ["claude-opus-4", { inputPerMTok: 15, outputPerMTok: 75 }],
  ["claude-sonnet-4", { inputPerMTok: 3, outputPerMTok: 15 }],
  ["claude-3-7-sonnet", { inputPerMTok: 3, outputPerMTok: 15 }],
  ["claude-3-5-sonnet", { inputPerMTok: 3, outputPerMTok: 15 }],
  ["claude-3-5-haiku", { inputPerMTok: 0.8, outputPerMTok: 4 }],
  ["claude-3-haiku", { inputPerMTok: 0.25, outputPerMTok: 1.25 }],
  ["claude-3-opus", { inputPerMTok: 15, outputPerMTok: 75 }],
  ["nova-pro", { inputPerMTok: 0.8, outputPerMTok: 3.2 }],
  ["nova-lite", { inputPerMTok: 0.06, outputPerMTok: 0.24 }],
  ["nova-micro", { inputPerMTok: 0.035, outputPerMTok: 0.14 }],
  ["llama3-3-70b", { inputPerMTok: 0.72, outputPerMTok: 0.72 }],
  ["mistral-large", { inputPerMTok: 2, outputPerMTok: 6 }]
];
function pricingFor(modelId) {
  const needle = modelId.toLowerCase();
  for (const [pattern, pricing] of PRICING) {
    if (needle.includes(pattern)) return pricing;
  }
  return void 0;
}
function estimateCost(modelId, usage2) {
  const pricing = pricingFor(modelId);
  if (!pricing) return void 0;
  return usage2.inputTokens / 1e6 * pricing.inputPerMTok + usage2.outputTokens / 1e6 * pricing.outputPerMTok;
}
var CHARS_PER_TOKEN = 3.6;
function estimateTokens(characters) {
  return Math.ceil(characters / CHARS_PER_TOKEN);
}
function formatTokens(count) {
  if (count < 1e3) return String(count);
  if (count < 1e6) {
    const thousands = count / 1e3;
    return `${thousands < 10 ? thousands.toFixed(1) : Math.round(thousands)}k`;
  }
  return `${(count / 1e6).toFixed(1)}M`;
}
var TokenAccount = class {
  #turns = [];
  #total = EMPTY_USAGE;
  #lastPromptTokens = 0;
  record(usage2, measured) {
    this.#turns.push({ ...usage2, measured });
    this.#total = addUsage(this.#total, usage2);
    if (usage2.inputTokens > 0) this.#lastPromptTokens = usage2.inputTokens;
  }
  get turns() {
    return this.#turns;
  }
  get total() {
    return this.#total;
  }
  /** Size of the most recent prompt — drives the context-fill indicator. */
  get lastPromptTokens() {
    return this.#lastPromptTokens;
  }
  /** False when any recorded turn was an estimate, so the UI can say so. */
  get fullyMeasured() {
    return this.#turns.length > 0 && this.#turns.every((turn) => turn.measured);
  }
  reset() {
    this.#turns = [];
    this.#total = EMPTY_USAGE;
    this.#lastPromptTokens = 0;
  }
};

// src/agent/loop.ts
var MAX_TRUNCATION_RETRIES = 2;
var MAX_EMPTY_RETRIES = 2;
var AgentLoop = class {
  constructor(options) {
    this.options = options;
  }
  #history = [];
  #controller;
  get history() {
    return this.#history;
  }
  setHistory(messages) {
    this.#history = [...repairTranscript(messages)];
  }
  clearHistory() {
    this.#history = [];
    this.options.executor.reset();
  }
  /** Hot-swap the provider and system prompt without restarting the loop. */
  reconfigure(provider2, systemPrompt) {
    this.options.provider = provider2;
    this.options.systemPrompt = systemPrompt;
  }
  /** Drop all but the most recent `keep` messages, preserving tool pairing. */
  compactHistory(keep) {
    const before = this.#history.length;
    if (before <= keep) return 0;
    this.#history = [...repairTranscript(this.#history.slice(before - keep))];
    this.options.executor.reset();
    return before - this.#history.length;
  }
  /** Request cancellation of the in-flight turn. */
  abort() {
    this.#controller?.abort();
  }
  get running() {
    return this.#controller !== void 0;
  }
  async run(userInput, callbacks) {
    const controller = new AbortController();
    this.#controller = controller;
    this.#history.push(userText(userInput));
    try {
      return await this.#drive(controller.signal, callbacks);
    } finally {
      this.#controller = void 0;
    }
  }
  async #drive(signal, callbacks) {
    const { maxIterations, stallLimit, extensionRatio, maxExtensions } = this.options;
    let iteration = 0;
    let budget = maxIterations;
    let extensions = 0;
    let toolCalls = 0;
    let usage2 = EMPTY_USAGE;
    let usageMeasured = true;
    const maxProviderCalls = maxIterations * (1 + maxExtensions * extensionRatio) + 8;
    let providerCalls = 0;
    const seenCalls = /* @__PURE__ */ new Set();
    let stalls = 0;
    let emptyRetries = 0;
    let truncationRetries = 0;
    while (iteration < budget) {
      if (signal.aborted) return this.#outcome("aborted", iteration, usage2, usageMeasured, toolCalls);
      if (providerCalls >= maxProviderCalls) {
        this.options.logger.warn("Provider call ceiling reached.", { providerCalls, iteration });
        break;
      }
      iteration++;
      callbacks.onIteration(iteration, budget);
      const tokenBudget = this.#tokenBudgetFor(truncationRetries);
      let turn;
      providerCalls++;
      try {
        turn = await this.#streamTurn(signal, callbacks, tokenBudget);
      } catch (thrown) {
        if (signal.aborted) return this.#outcome("aborted", iteration, usage2, usageMeasured, toolCalls);
        const error = toAresError(thrown, "PROVIDER_UNAVAILABLE");
        return { ...this.#outcome("failed", iteration, usage2, usageMeasured, toolCalls), error };
      }
      if (turn.usage !== void 0) usage2 = addUsage(usage2, turn.usage);
      else {
        usageMeasured = false;
        usage2 = addUsage(usage2, { inputTokens: 0, outputTokens: estimateTokens(turn.textLength) });
      }
      if (signal.aborted) {
        if (turn.content.length > 0) this.#history.push(assistantMessage(turn.content));
        return this.#outcome("aborted", iteration, usage2, usageMeasured, toolCalls);
      }
      if (turn.truncatedToolCall) {
        if (truncationRetries < MAX_TRUNCATION_RETRIES) {
          truncationRetries++;
          iteration--;
          callbacks.onNotice(
            `The response was cut off mid tool call. Retrying with a larger output budget (attempt ${truncationRetries + 1}).`
          );
          continue;
        }
        callbacks.onNotice(
          "The model keeps exceeding its output limit on a single tool call. Ask it to write the file in smaller sections with append_file."
        );
      }
      truncationRetries = 0;
      if (turn.content.length === 0) {
        if (emptyRetries < MAX_EMPTY_RETRIES) {
          emptyRetries++;
          iteration--;
          callbacks.onNotice(`The model returned nothing. Retrying (attempt ${emptyRetries + 1}).`);
          continue;
        }
        return {
          ...this.#outcome("failed", iteration, usage2, usageMeasured, toolCalls),
          error: toAresError(
            new Error(
              "The model returned an empty response three times. The context is probably too large for this model \u2014 try /clear and a narrower request, or switch to a model with a bigger context window."
            ),
            "PROVIDER_PROTOCOL"
          )
        };
      }
      emptyRetries = 0;
      this.#history.push(assistantMessage(turn.content));
      if (turn.toolUses.length === 0) {
        return this.#outcome("completed", iteration, usage2, usageMeasured, toolCalls);
      }
      let madeProgress = false;
      for (const call of turn.toolUses) {
        const signature = `${call.name}:${stableStringify(call.input)}`;
        if (!seenCalls.has(signature)) {
          seenCalls.add(signature);
          madeProgress = true;
        }
      }
      const toolContext = {
        ...this.options.toolContext,
        signal,
        timeoutMs: this.options.toolTimeoutMs
      };
      const execution = await this.options.executor.run(turn.toolUses, toolContext, callbacks);
      toolCalls += turn.toolUses.length;
      this.#history.push(userMessage(...execution.results));
      if (execution.allCached) madeProgress = false;
      stalls = madeProgress ? 0 : stalls + 1;
      if (stalls >= stallLimit) {
        this.options.logger.info("Agent stalled; requesting a final answer.", { iteration, stalls });
        callbacks.onNotice(
          `The agent repeated the same actions ${stalls} times without progress. Asking it to summarise what it has.`
        );
        const final2 = await this.#requestFinalAnswer(signal, callbacks, usage2);
        return { ...final2, status: "stalled", iterations: iteration, toolCalls };
      }
      if (iteration >= budget - 1 && madeProgress && extensions < maxExtensions) {
        extensions++;
        const granted = Math.max(1, Math.ceil(maxIterations * extensionRatio));
        budget += granted;
        callbacks.onNotice(
          `Still making progress \u2014 extending the budget by ${granted} steps (${extensions}/${maxExtensions}).`
        );
      }
    }
    this.options.logger.info("Iteration budget exhausted.", { iteration, budget });
    callbacks.onNotice("Step budget reached. Asking the agent to summarise what it completed.");
    const final = await this.#requestFinalAnswer(signal, callbacks, usage2);
    return { ...final, status: "budget_exhausted", iterations: iteration, toolCalls };
  }
  /**
   * Ask the model for a closing summary with no tools available.
   *
   * This is what turns "Max iterations (50) reached" — the previous behaviour,
   * an error with none of the work surfaced — into the user receiving whatever
   * analysis the agent had actually produced.
   */
  async #requestFinalAnswer(signal, callbacks, usageSoFar) {
    let usage2 = usageSoFar;
    try {
      const turn = await this.#streamTurn(
        signal,
        callbacks,
        Math.max(this.options.maxTokens, 4096),
        {
          systemSuffix: "\n\nYou have no tool calls left. Do not request any tool. Using only what you have already gathered, give the user your final answer now: what you did, what you found, and anything left outstanding. Be honest about what you could not complete.",
          withoutTools: true
        }
      );
      if (turn.usage !== void 0) usage2 = addUsage(usage2, turn.usage);
      if (turn.content.length > 0) {
        this.#history.push(assistantMessage(turn.content));
      }
      return this.#outcome("completed", 0, usage2, turn.usage !== void 0, 0);
    } catch (thrown) {
      return {
        ...this.#outcome("failed", 0, usage2, false, 0),
        error: toAresError(thrown, "PROVIDER_UNAVAILABLE")
      };
    }
  }
  /**
   * Output-token budget for this attempt.
   *
   * Doubling per truncation retry, capped, rather than the previous
   * `maxTokens * (retries + 2)` with a 16 384 floor — which on a configured
   * `maxTokens` of 32 768 asked for 98 304 output tokens on the second retry and
   * was rejected outright by Bedrock as exceeding the model limit.
   */
  #tokenBudgetFor(truncationRetries) {
    if (truncationRetries === 0) return this.options.maxTokens;
    const scaled = this.options.maxTokens * 2 ** truncationRetries;
    return Math.min(scaled, 64e3);
  }
  /** Consume one provider stream, accumulating content blocks. */
  async #streamTurn(signal, callbacks, maxTokens, options = {}) {
    const tools2 = options.withoutTools === true ? [] : this.options.registry.specs();
    const systemPrompt = `${this.options.systemPrompt}${options.systemSuffix ?? ""}`;
    const fitted = this.options.contextManager.fit(
      repairTranscript(this.#history),
      systemPrompt,
      tools2
    );
    if (fitted.compacted) {
      const parts = [];
      if (fitted.droppedMessages > 0) parts.push(`dropped ${fitted.droppedMessages} older messages`);
      if (fitted.degradedResults > 0) parts.push(`trimmed ${fitted.degradedResults} older tool results`);
      if (parts.length > 0) callbacks.onNotice(`Context is full \u2014 ${parts.join(" and ")} to fit.`);
    }
    const accumulator = new TurnAccumulator();
    const stream = this.options.provider.stream({
      messages: fitted.messages,
      systemPrompt,
      tools: tools2,
      maxTokens,
      temperature: this.options.temperature,
      signal
    });
    for await (const event of stream) {
      if (signal.aborted) break;
      callbacks.onStreamEvent(event);
      accumulator.accept(event);
    }
    return accumulator.finish();
  }
  #outcome(status2, iterations, usage2, usageMeasured, toolCalls) {
    return { status: status2, iterations, usage: usage2, usageMeasured, toolCalls };
  }
};
var TurnAccumulator = class {
  #blocks = [];
  #text = "";
  #textLength = 0;
  /** Tool calls that started but have not yet ended, in arrival order. */
  #open = /* @__PURE__ */ new Map();
  #stopReason;
  #usage;
  accept(event) {
    switch (event.type) {
      case "text_delta":
        this.#text += event.text;
        this.#textLength += event.text.length;
        break;
      case "tool_use_start":
        this.#flushText();
        this.#open.set(event.id, { name: event.name, json: "" });
        break;
      case "tool_use_delta": {
        const open3 = this.#open.get(event.id);
        if (open3) open3.json += event.partialJson;
        break;
      }
      case "tool_use_end": {
        const open3 = this.#open.get(event.id);
        if (!open3) break;
        this.#open.delete(event.id);
        this.#blocks.push(toolUse(event.id, open3.name, parseToolInput(open3.json)));
        break;
      }
      case "message_end":
        this.#stopReason = event.stopReason;
        if (event.usage !== void 0) this.#usage = event.usage;
        this.#flushText();
        break;
    }
  }
  finish() {
    this.#flushText();
    const truncatedToolCall = this.#open.size > 0;
    this.#open.clear();
    const toolUses = this.#blocks.filter((block) => block.type === "tool_use");
    return {
      content: this.#blocks,
      toolUses,
      stopReason: this.#stopReason,
      usage: this.#usage,
      truncatedToolCall: truncatedToolCall && this.#stopReason !== "end_turn",
      textLength: this.#textLength
    };
  }
  #flushText() {
    if (this.#text === "") return;
    if (this.#text.trim() !== "") this.#blocks.push(text(this.#text));
    this.#text = "";
  }
};
function parseToolInput(json) {
  const trimmed = json.trim();
  if (trimmed === "") return {};
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value).sort(
    ([a], [b]) => a.localeCompare(b)
  );
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}

// src/agent/context.ts
var RECENT_MESSAGES = 8;
var DEGRADED_RESULT_CHARS = 400;
var ContextManager = class {
  constructor(budget, logger) {
    this.budget = budget;
    this.logger = logger;
  }
  /** Fixed overhead of the system prompt plus tool declarations, in tokens. */
  overheadTokens(systemPrompt, tools2) {
    let characters = systemPrompt.length;
    for (const tool of tools2) {
      characters += tool.name.length + tool.description.length;
      characters += JSON.stringify(tool.inputSchema).length;
      characters += 40;
    }
    return estimateTokens(characters);
  }
  estimateTranscriptTokens(messages) {
    let characters = 0;
    for (const message of messages) {
      characters += messageSize(message) + 8;
    }
    return estimateTokens(characters);
  }
  /**
   * Shrink the transcript to fit the available budget.
   *
   * The first message is always preserved: it is the user's task, and losing it
   * makes the model drift. The last `RECENT_MESSAGES` are preserved intact
   * because that is the working state of the current turn.
   */
  fit(messages, systemPrompt, tools2) {
    const overhead = this.overheadTokens(systemPrompt, tools2);
    const available = Math.max(
      1024,
      Math.floor(this.budget.contextWindow * this.budget.ratio) - overhead - this.budget.reservedForOutput
    );
    let current = this.estimateTranscriptTokens(messages);
    if (current <= available) {
      return {
        messages,
        estimatedTokens: current,
        budgetTokens: available,
        compacted: false,
        droppedMessages: 0,
        degradedResults: 0
      };
    }
    let working = [...messages];
    let degraded = 0;
    const protectedFrom = Math.max(1, working.length - RECENT_MESSAGES);
    for (let index = 1; index < protectedFrom && current > available; index++) {
      const message = working[index];
      if (!message) continue;
      const { content, changed } = degradeContent(message.content);
      if (!changed) continue;
      working[index] = { role: message.role, content };
      degraded++;
      current = this.estimateTranscriptTokens(working);
    }
    let dropped = 0;
    while (current > available && working.length > RECENT_MESSAGES + 1) {
      const evictCount = evictionSize(working, 1);
      if (evictCount === 0) break;
      working.splice(1, evictCount);
      dropped += evictCount;
      current = this.estimateTranscriptTokens(working);
    }
    if (current > available) {
      working = working.map((message, index) => {
        if (index === 0) return message;
        const { content } = degradeContent(message.content, 1200);
        return { role: message.role, content };
      });
      current = this.estimateTranscriptTokens(working);
    }
    if (current > available) {
      this.logger.warn("Transcript still exceeds the context budget after compaction.", {
        estimatedTokens: current,
        budgetTokens: available
      });
    }
    this.logger.debug("Compacted transcript.", {
      from: messages.length,
      to: working.length,
      dropped,
      degraded,
      estimatedTokens: current,
      budgetTokens: available
    });
    return {
      messages: working,
      estimatedTokens: current,
      budgetTokens: available,
      compacted: true,
      droppedMessages: dropped,
      degradedResults: degraded
    };
  }
  /**
   * Fraction of the budget currently used, for the UI indicator.
   *
   * Reported against the *usable* budget rather than the raw window, so "90%"
   * genuinely means "close to compaction" — the previous UI compared the last
   * prompt against a hardcoded 200 000 regardless of the active model, so on
   * Ollama it always showed a near-empty bar.
   */
  utilisation(promptTokens, systemPrompt, tools2) {
    const overhead = this.overheadTokens(systemPrompt, tools2);
    const available = Math.max(
      1,
      Math.floor(this.budget.contextWindow * this.budget.ratio) - overhead - this.budget.reservedForOutput
    );
    return Math.min(1, promptTokens / available);
  }
};
function evictionSize(messages, index) {
  const first = messages[index];
  if (!first) return 0;
  const pending = new Set(first.content.filter(isToolUse).map((block) => block.id));
  if (pending.size === 0) return 1;
  let count = 1;
  for (let cursor = index + 1; cursor < messages.length && pending.size > 0; cursor++) {
    const message = messages[cursor];
    if (!message) break;
    for (const block of message.content) {
      if (isToolResult(block)) pending.delete(block.toolUseId);
    }
    count++;
  }
  return count;
}
function degradeContent(content, limit = DEGRADED_RESULT_CHARS) {
  let changed = false;
  const output = content.map((block) => {
    if (isToolResult(block) && block.content.length > limit) {
      changed = true;
      return {
        ...block,
        content: `${block.content.slice(0, limit)}
\u2026 [older tool output trimmed to fit the context window \u2014 call the tool again if you need the full result]`
      };
    }
    if (isText(block) && block.text.length > limit * 3) {
      changed = true;
      return {
        ...block,
        text: `${block.text.slice(0, limit * 3)}
\u2026 [trimmed to fit the context window]`
      };
    }
    return block;
  });
  return { content: output, changed };
}

// src/domain/tool.ts
var RISK_ORDER = {
  read: 0,
  write: 1,
  execute: 2,
  destructive: 3
};
var ok = (content, display2) => ({
  content,
  isError: false,
  ...display2 !== void 0 ? { display: display2 } : {}
});
var fail = (content, display2) => ({
  content,
  isError: true,
  ...display2 !== void 0 ? { display: display2 } : {}
});
function eraseTool(tool) {
  return {
    name: tool.name,
    description: tool.description,
    input: tool.input,
    risk: tool.risk,
    ...tool.escalate !== void 0 ? { escalate: (input) => tool.escalate?.(input) } : {},
    ...tool.summarise !== void 0 ? { summarise: (input) => tool.summarise?.(input) ?? tool.name } : {},
    execute: (input, context) => tool.execute(input, context)
  };
}
function defineTool(tool) {
  return tool;
}

// src/security/command-policy.ts
var READ_ONLY_COMMANDS = /* @__PURE__ */ new Set([
  "ls",
  "dir",
  "pwd",
  "cd",
  "echo",
  "cat",
  "head",
  "tail",
  "wc",
  "file",
  "stat",
  "which",
  "where",
  "type",
  "whoami",
  "hostname",
  "date",
  "uname",
  "env",
  "printenv",
  "find",
  "grep",
  "rg",
  "ag",
  "fd",
  "tree",
  "du",
  "df",
  "sort",
  "uniq",
  "cut",
  "diff",
  "node",
  "python",
  "python3",
  "ruby",
  "go",
  "java",
  // --version style probes
  "true",
  "false",
  "sleep",
  "basename",
  "dirname",
  "realpath",
  "readlink"
]);
var READ_ONLY_GIT = /* @__PURE__ */ new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "remote",
  "config",
  "rev-parse",
  "describe",
  "blame",
  "shortlog",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "cat-file",
  "symbolic-ref",
  "for-each-ref",
  "reflog",
  "stash"
]);
var RULES = [
  // ── Irreversible filesystem destruction ────────────────────────────────
  { pattern: /\brm\s+(-\S*[rf]\S*\s+)+/, risk: "destructive", reason: "Recursive or forced file deletion (rm -rf)" },
  { pattern: /\brm\s+.*\s+\/(\s|$)/, risk: "destructive", reason: "Deletion targeting the filesystem root" },
  { pattern: /\b(shred|srm)\b/, risk: "destructive", reason: "Secure deletion \u2014 unrecoverable" },
  { pattern: /\bmkfs(\.\w+)?\b/, risk: "destructive", reason: "Formats a filesystem" },
  { pattern: /\bdd\s+.*\bof=/, risk: "destructive", reason: "Raw block write (dd of=)" },
  { pattern: />\s*\/dev\/(sd|nvme|disk|hd)/, risk: "destructive", reason: "Writes directly to a block device" },
  { pattern: /\b(fdisk|parted|diskutil\s+erase)\b/, risk: "destructive", reason: "Partition table modification" },
  { pattern: /\bRemove-Item\b.*-Recurse.*-Force/i, risk: "destructive", reason: "Recursive forced deletion (PowerShell)" },
  { pattern: /\b(rd|rmdir)\s+\/s\b/i, risk: "destructive", reason: "Recursive directory removal (Windows)" },
  // ── Irreversible VCS operations ────────────────────────────────────────
  { pattern: /\bgit\s+push\b.*(--force\b|--force-with-lease\b|(^|\s)-f(\s|$))/, risk: "destructive", reason: "Force push \u2014 can discard remote history" },
  { pattern: /\bgit\s+reset\s+--hard\b/, risk: "destructive", reason: "Discards uncommitted work irrecoverably" },
  { pattern: /\bgit\s+clean\s+-\S*f/, risk: "destructive", reason: "Deletes untracked files" },
  { pattern: /\bgit\s+branch\s+-\S*D\b/, risk: "destructive", reason: "Force-deletes a branch" },
  { pattern: /\bgit\s+(checkout|restore)\s+(--\s|\.)/, risk: "destructive", reason: "Overwrites local changes" },
  { pattern: /\bgit\s+filter-(branch|repo)\b/, risk: "destructive", reason: "Rewrites repository history" },
  { pattern: /\bgit\s+push\b/, risk: "destructive", reason: "Publishes commits to a remote" },
  // ── Privilege escalation ───────────────────────────────────────────────
  { pattern: /(^|\s)(sudo|doas|runas)\s/, risk: "destructive", reason: "Runs with elevated privileges" },
  { pattern: /(^|\s)su\s/, risk: "destructive", reason: "Switches user" },
  { pattern: /\bchmod\s+(-\S+\s+)*(777|a\+rwx)\b/, risk: "destructive", reason: "Grants world-writable permissions" },
  { pattern: /\bchown\s+-\S*R/, risk: "destructive", reason: "Recursive ownership change" },
  // ── Remote code execution ──────────────────────────────────────────────
  { pattern: /\b(curl|wget|iwr|Invoke-WebRequest)\b[^|;&]*[|]\s*(ba|z|k|fi)?sh\b/i, risk: "destructive", reason: "Pipes downloaded content into a shell" },
  { pattern: /\b(curl|wget)\b[^|;&]*[|]\s*(sudo|python\d?|node|perl|ruby)\b/i, risk: "destructive", reason: "Pipes downloaded content into an interpreter" },
  { pattern: /\bIEX\b|\bInvoke-Expression\b/i, risk: "destructive", reason: "Evaluates a dynamically built command (PowerShell)" },
  { pattern: /\beval\s/, risk: "execute", reason: "Evaluates a dynamically built command" },
  // ── Credential / secret exposure ───────────────────────────────────────
  { pattern: /(\.ssh\/|\.aws\/credentials|\.npmrc|\.netrc|id_[re]sa|\.pem\b|\.env\b)/, risk: "destructive", reason: "Touches credential material" },
  { pattern: /\b(printenv|env|set)\b\s*[|>]/, risk: "execute", reason: "Exports the environment, which may contain secrets" },
  { pattern: /\bhistory\b/, risk: "execute", reason: "Reads shell history, which may contain secrets" },
  // ── System state ───────────────────────────────────────────────────────
  { pattern: /\b(shutdown|reboot|halt|poweroff)\b/, risk: "destructive", reason: "Shuts down or reboots the machine" },
  { pattern: /\b(kill|pkill|killall|taskkill)\b/, risk: "execute", reason: "Terminates processes" },
  { pattern: /\b(systemctl|service|launchctl|sc)\b/, risk: "destructive", reason: "Modifies system services" },
  { pattern: /\biptables\b|\bufw\b|\bnetsh\s+advfirewall\b/i, risk: "destructive", reason: "Modifies firewall rules" },
  { pattern: /\b(docker|podman)\s+(rm|rmi|system\s+prune|volume\s+rm)\b/, risk: "destructive", reason: "Deletes container resources" },
  { pattern: /\bkubectl\s+(delete|drain|cordon)\b/, risk: "destructive", reason: "Mutates a Kubernetes cluster" },
  { pattern: /\bterraform\s+(apply|destroy)\b/, risk: "destructive", reason: "Mutates live infrastructure" },
  { pattern: /\baws\s+\S+\s+(delete|terminate|remove)/, risk: "destructive", reason: "Deletes a cloud resource" },
  // ── Data stores ────────────────────────────────────────────────────────
  { pattern: /\b(drop|truncate)\s+(table|database|schema)\b/i, risk: "destructive", reason: "Destroys database objects" },
  { pattern: /\bdelete\s+from\b(?![\s\S]*\bwhere\b)/i, risk: "destructive", reason: "Unqualified DELETE \u2014 removes every row" },
  { pattern: /\bflushall\b|\bflushdb\b/i, risk: "destructive", reason: "Wipes a Redis database" },
  // ── Publishing ─────────────────────────────────────────────────────────
  { pattern: /\b(npm|pnpm|yarn)\s+(publish|unpublish|deprecate)\b/, risk: "destructive", reason: "Publishes to a package registry" },
  { pattern: /\b(gh|glab)\s+\w+\s+(create|merge|close|delete)\b/, risk: "destructive", reason: "Mutates a hosted repository" },
  { pattern: /\bpip\s+install\b/, risk: "execute", reason: "Installs packages, which can run arbitrary setup code" },
  { pattern: /\b(npm|pnpm|yarn)\s+(install|add|ci)\b/, risk: "execute", reason: "Installs packages, which can run lifecycle scripts" },
  // ── Long-running / backgrounded ────────────────────────────────────────
  { pattern: /(^|[^&])&\s*$/, risk: "execute", reason: "Backgrounds the process \u2014 it will be reaped when the tool returns" },
  { pattern: /\bnohup\b|\bdisown\b|\bscreen\b|\btmux\b/, risk: "execute", reason: "Attempts to detach a process" }
];
var CHAINING = /[;&|`$(){}<>]|\|\||&&|\$\(|\n|\r/;
function assessCommand(rawCommand) {
  const command = normalise(rawCommand);
  const reasons = [];
  let risk = "execute";
  for (const rule of RULES) {
    if (rule.pattern.test(command)) {
      reasons.push(rule.reason);
      if (rankOf(rule.risk) > rankOf(risk)) risk = rule.risk;
    }
  }
  if (reasons.length > 0) {
    return { risk, reasons, readOnly: false };
  }
  if (isDefinitelyReadOnly(rawCommand)) {
    return { risk: "read", reasons: [], readOnly: true };
  }
  return {
    risk: "execute",
    reasons: ["Runs an arbitrary shell command"],
    readOnly: false
  };
}
function isDefinitelyReadOnly(rawCommand) {
  const command = rawCommand.trim();
  if (command === "" || CHAINING.test(command)) return false;
  const tokens = command.split(/\s+/);
  const head = tokens[0];
  if (head === void 0) return false;
  if (head.includes("=") || head.includes("/") || head.includes("\\")) return false;
  const name = head.toLowerCase();
  if (name === "git") {
    const subcommand = tokens.find((token, index) => index > 0 && !token.startsWith("-"));
    return subcommand !== void 0 && READ_ONLY_GIT.has(subcommand.toLowerCase());
  }
  if (!READ_ONLY_COMMANDS.has(name)) return false;
  if (["node", "python", "python3", "ruby", "go", "java"].includes(name)) {
    return tokens.slice(1).every((token) => /^-{1,2}(v|version|h|help)$/i.test(token));
  }
  if (name === "find") {
    return !tokens.some((token) => /^-(exec|execdir|delete|ok|okdir|fprint)/.test(token));
  }
  return true;
}
function normalise(command) {
  return command.replace(/["']/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}
function rankOf(risk) {
  return { read: 0, write: 1, execute: 2, destructive: 3 }[risk];
}

// src/agent/permissions.ts
var PermissionBroker = class {
  constructor(options) {
    this.options = options;
    this.#autoApprove = new Set(options.autoApprove);
  }
  /** Session grants, keyed by `grantKey`. */
  #grants = /* @__PURE__ */ new Set();
  #autoApprove;
  /**
   * Decide whether a call may proceed, prompting if necessary.
   *
   * @param risk  Effective risk from `ToolRegistry.riskOf`, already escalated.
   */
  async authorise(toolName, input, risk, summary) {
    if (RISK_ORDER[risk] <= RISK_ORDER[this.options.promptAbove]) {
      return { allowed: true };
    }
    if (this.#autoApprove.has(toolName) && risk !== "destructive") {
      return { allowed: true };
    }
    const key = grantKey(toolName, input);
    if (risk !== "destructive" && this.#grants.has(key)) {
      return { allowed: true };
    }
    const reasons = risk === "destructive" || toolName === "execute_command" ? describeReasons(toolName, input, risk) : [];
    const response = await this.options.prompter({
      toolName,
      summary,
      risk,
      reasons,
      input
    });
    if (response.answer === "deny") {
      this.options.logger.info("Tool call denied by the user.", { tool: toolName, risk });
      return {
        allowed: false,
        denialReason: response.note !== void 0 && response.note !== "" ? `The user denied this action and said: ${response.note}` : "The user denied this action. Do not retry it. Ask what they would like instead, or take a different approach."
      };
    }
    if (response.answer === "always") {
      if (risk === "destructive") {
        this.options.logger.warn('Refusing to persist an "always" grant for a destructive action.', {
          tool: toolName
        });
      } else {
        this.#grants.add(key);
        this.options.logger.debug("Recorded a session permission grant.", { tool: toolName, key });
      }
    }
    return {
      allowed: true,
      ...response.note !== void 0 && response.note !== "" ? { note: response.note } : {}
    };
  }
  /** Session grants, for display by `/permissions`. */
  grants() {
    return [...this.#grants];
  }
  clearGrants() {
    this.#grants.clear();
  }
};
function grantKey(toolName, input) {
  if (toolName !== "execute_command") return `tool:${toolName}`;
  const command = typeof input["command"] === "string" ? input["command"] : "";
  return `cmd:${commandShape(command)}`;
}
function commandShape(command) {
  const trimmed = command.trim();
  if (/[;&|`$(){}<>]/.test(trimmed)) return `complex:${trimmed}`;
  const tokens = trimmed.split(/\s+/).filter((token) => token !== "");
  const head = tokens[0] ?? "";
  const sub = tokens.slice(1).find((token) => !token.startsWith("-"));
  return sub !== void 0 ? `${head} ${sub}` : head;
}
function describeReasons(toolName, input, risk) {
  if (toolName === "execute_command" && typeof input["command"] === "string") {
    const assessment = assessCommand(input["command"]);
    if (assessment.reasons.length > 0) return assessment.reasons;
  }
  if (risk === "destructive") return ["This action is hard or impossible to undo"];
  return [];
}
async function ensureDir(path, mode = 448) {
  await mkdir(path, { recursive: true, mode });
}
async function writeFileAtomic(path, contents, options = {}) {
  const mode = options.mode ?? 384;
  const dir = dirname(path);
  await ensureDir(dir, mode === 384 ? 448 : 493);
  const temp = join(dir, `.${randomBytes(8).toString("hex")}.tmp`);
  try {
    await writeFile(temp, contents, { encoding: "utf8", mode });
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {
    });
    throw error;
  }
}
async function writeJsonAtomic(path, value, options = {}) {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}
`, options);
}
async function readJson(path, onCorrupt) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return void 0;
    throw error;
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    onCorrupt?.(error);
    return void 0;
  }
}
function isNotFound(error) {
  return typeof error === "object" && error !== null && error.code === "ENOENT";
}
async function removeFile(path) {
  try {
    await unlink(path);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

// src/agent/prompt.ts
var IDENTITY = `You are ARES (Autonomous Reasoning & Execution System), a terminal-based AI coding agent. You read code, make changes, run commands, and use git inside the user's workspace.`;
var COMMUNICATION = `## Communication
- Be concise. Lead with the answer.
- Explain reasoning only for non-obvious choices.
- When unsure, say so.`;
var INVESTIGATION = `## Before changing code
- Read the relevant code first. Use \`glob\` to find paths, \`grep\` to find symbols.
- Match existing style and conventions.
- Ask clarifying questions all at once, not one at a time.`;
var TOOL_DISCIPLINE = `## Tools
- Batch independent calls in one response.
- Prefer \`edit_file\` over \`write_file\` for existing files.
- If a tool fails, read the error \u2014 do not retry the same call.`;
var COMPLETION = `## Completion
- If you say you will do something, do it in the same response.
- Keep working until done, then give a short summary.`;
var SAFETY = `## Safety
- Denied actions: take a different approach, do not retry.
- Never write real credentials into files.
- Long-running processes cannot survive a tool call \u2014 tell the user the command.`;
var VERIFICATION = `## Verification
- Only run/test code when the user asks you to.
- After a change, suggest the command to verify it.`;
var MODE_GUIDANCE = {
  interactive: `You are in an interactive session. The user can interrupt you. Ask when it saves work.`,
  oneshot: `Non-interactive single request. Make reasonable assumptions and continue.`,
  workflow: `Automated workflow step. Follow instructions exactly.`
};
function buildSystemPrompt(context) {
  const sections = [
    IDENTITY,
    COMMUNICATION,
    INVESTIGATION,
    TOOL_DISCIPLINE,
    COMPLETION,
    SAFETY,
    VERIFICATION,
    MODE_GUIDANCE[context.mode],
    `Workspace: ${context.workspaceRoot} | OS: ${process.platform} | Model: ${context.model}
Paths must stay inside the workspace root.`
  ];
  if (context.projectInstructions !== void 0 && context.projectInstructions.trim() !== "") {
    sections.push(renderProjectInstructions(context.projectInstructions));
  }
  if (context.extra !== void 0 && context.extra.trim() !== "") {
    sections.push(context.extra.trim());
  }
  return sections.join("\n\n");
}
function renderProjectInstructions(contents) {
  const capped = contents.length > 6e3 ? `${contents.slice(0, 6e3)}
\u2026[truncated]` : contents;
  return `## Project instructions
<project-instructions>
${capped}
</project-instructions>`;
}
var INSTRUCTION_FILES = ["AGENTS.md", join(".ares", "AGENTS.md"), "ARES.md", "CONVENTIONS.md"];
async function loadProjectInstructions(workspaceRoot, logger) {
  for (const candidate of INSTRUCTION_FILES) {
    try {
      const contents = await readFile(join(workspaceRoot, candidate), "utf8");
      if (contents.trim() === "") continue;
      logger.debug("Loaded project instructions.", { file: candidate });
      return contents;
    } catch (error) {
      if (isNotFound(error)) continue;
      logger.debug("Could not read project instructions.", { file: candidate, error });
    }
  }
  return void 0;
}

// src/agent/tool-executor.ts
var ReadCache = class {
  #entries = /* @__PURE__ */ new Map();
  #missing = /* @__PURE__ */ new Set();
  key(name, input) {
    if (name !== "read_file") return void 0;
    const path = input["path"];
    if (typeof path !== "string") return void 0;
    const offset = input["offset"];
    const limit = input["limit"];
    return `${path}|${typeof offset === "number" ? offset : ""}|${typeof limit === "number" ? limit : ""}`;
  }
  get(key) {
    return this.#entries.get(key);
  }
  knownMissing(key) {
    return this.#missing.has(key);
  }
  store(key, content, isError) {
    if (isError) this.#missing.add(key);
    else this.#entries.set(key, content);
  }
  /** Invalidate every cached range for a path, plus any negative entry. */
  invalidate(path) {
    const prefix = `${path}|`;
    for (const key of [...this.#entries.keys()]) {
      if (key.startsWith(prefix)) this.#entries.delete(key);
    }
    for (const key of [...this.#missing]) {
      if (key.startsWith(prefix)) this.#missing.delete(key);
    }
  }
  clear() {
    this.#entries.clear();
    this.#missing.clear();
  }
};
var ToolExecutor = class {
  constructor(options) {
    this.options = options;
  }
  #cache = new ReadCache();
  /** Clear per-conversation state. Called on `/clear`. */
  reset() {
    this.#cache.clear();
  }
  async run(calls, context, callbacks) {
    const results = [];
    let cached = 0;
    let anyDenied = false;
    let failures = 0;
    for (const call of calls) {
      if (context.signal.aborted) {
        results.push(toolResult(call.id, call.name, "Interrupted by the user before this ran.", true));
        continue;
      }
      const summary = this.options.registry.summarise(call.name, call.input);
      const event = { id: call.id, name: call.name, summary, input: call.input };
      const startedAt = Date.now();
      const cacheKey = this.#cache.key(call.name, call.input);
      if (cacheKey !== void 0) {
        if (this.#cache.knownMissing(cacheKey)) {
          const content2 = `File not found: ${String(call.input["path"])} (already attempted this turn). Use \`glob\` to find the correct path instead of guessing.`;
          callbacks.onToolStart(event);
          const result2 = { content: content2, isError: true };
          callbacks.onToolFinish({ ...event, result: result2, durationMs: 0, fromCache: true });
          results.push(toolResult(call.id, call.name, content2, true));
          cached++;
          failures++;
          continue;
        }
        const hit = this.#cache.get(cacheKey);
        if (hit !== void 0) {
          callbacks.onToolStart(event);
          const result2 = { content: hit, isError: false };
          callbacks.onToolFinish({ ...event, result: result2, durationMs: 0, fromCache: true });
          results.push(toolResult(call.id, call.name, hit, false));
          cached++;
          continue;
        }
      }
      const risk = this.options.registry.riskOf(call.name, call.input);
      const decision = await this.options.permissions.authorise(call.name, call.input, risk, summary);
      if (!decision.allowed) {
        anyDenied = true;
        const content2 = decision.denialReason ?? "Denied by the user.";
        callbacks.onToolStart(event);
        callbacks.onToolFinish({
          ...event,
          result: { content: content2, isError: true },
          durationMs: 0,
          fromCache: false
        });
        results.push(toolResult(call.id, call.name, content2, true));
        continue;
      }
      callbacks.onToolStart(event);
      const timeoutMs = call.name === "execute_command" ? this.options.commandTimeoutMs : void 0;
      const result = await this.options.registry.execute(call.name, call.input, {
        context,
        ...timeoutMs !== void 0 ? { timeoutMs } : {}
      });
      const durationMs = Date.now() - startedAt;
      const content = decision.note !== void 0 ? `[The user approved this and added: ${decision.note}]

${result.content}` : result.content;
      if (result.isError) failures++;
      callbacks.onToolFinish({ ...event, result: { ...result, content }, durationMs, fromCache: false });
      results.push(toolResult(call.id, call.name, content, result.isError));
      if (cacheKey !== void 0) this.#cache.store(cacheKey, content, result.isError);
      if (!result.isError && isMutation(call.name)) {
        const path = call.input["path"];
        if (typeof path === "string") this.#cache.invalidate(path);
      }
      if (!result.isError && call.name === "execute_command") this.#cache.clear();
    }
    return {
      results,
      allCached: cached > 0 && cached === calls.length,
      anyDenied,
      failures
    };
  }
};
function isMutation(toolName) {
  return toolName === "write_file" || toolName === "edit_file" || toolName === "append_file";
}
var PROVIDER_IDS = ["bedrock", "ollama", "ollama-cloud", "gateway"];
var httpUrl = (label) => z.string().trim().min(1).refine(
  (value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  },
  { message: `${label} must be a valid http(s) URL` }
).transform((value) => value.replace(/\/+$/, ""));
var bedrockSchema = z.object({
  region: z.string().trim().min(1).default("us-east-1"),
  /** Named AWS profile. Omit to use the default credential chain. */
  profile: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).default("us.anthropic.claude-sonnet-4-20250514-v1:0"),
  /** Model context window in tokens, used for the context budget. */
  contextWindow: z.number().int().min(4096).max(2e6).default(2e5),
  /**
   * When true, prompt the user to select from available models on first use.
   * Once a model is chosen it is persisted and this has no further effect.
   */
  promptModelSelection: z.boolean().default(false)
}).strict();
var ollamaSchema = z.object({
  baseUrl: httpUrl("ollama.baseUrl").default("http://localhost:11434"),
  model: z.string().trim().min(1).default("llama3.1"),
  /**
   * Ollama's own default is ~4k, which silently truncates prompts and was the
   * root cause of the "model returned an empty response" class of bugs.
   */
  numCtx: z.number().int().min(2048).max(2e6).default(32768)
}).strict();
var ollamaCloudSchema = z.object({
  baseUrl: httpUrl("ollamaCloud.baseUrl").default("https://ollama.com"),
  apiKey: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).default("gpt-oss:120b-cloud"),
  numCtx: z.number().int().min(2048).max(2e6).default(65536)
}).strict();
var gatewaySchema = z.object({
  /** No default: a gateway is infrastructure you must own and point at. */
  baseUrl: httpUrl("gateway.baseUrl").optional(),
  apiKey: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  contextWindow: z.number().int().min(4096).max(2e6).default(2e5)
}).strict();
var jiraSchema = z.object({
  baseUrl: httpUrl("jira.baseUrl").optional(),
  /** Atlassian account email. Present ⇒ Basic auth; absent ⇒ Bearer. */
  email: z.string().trim().email().optional(),
  token: z.string().trim().min(1).optional(),
  defaultProject: z.string().trim().regex(/^[A-Z][A-Z0-9_]*$/, "Project key must be UPPERCASE").optional()
}).strict();
var githubSchema = z.object({
  token: z.string().trim().min(1).optional(),
  owner: z.string().trim().min(1).optional(),
  repo: z.string().trim().min(1).optional(),
  apiBaseUrl: httpUrl("github.apiBaseUrl").default("https://api.github.com")
}).strict();
var azureDevOpsSchema = z.object({
  orgUrl: httpUrl("azureDevOps.orgUrl").optional(),
  pat: z.string().trim().min(1).optional()
}).strict();
var mcpServerSchema = z.object({
  command: z.string().trim().min(1),
  args: z.array(z.string()).default([]),
  /**
   * Extra environment for the server process. ARES passes a *filtered* parent
   * environment plus these — see `mcp/stdio-transport.ts`.
   */
  env: z.record(z.string(), z.string()).default({}),
  cwd: z.string().trim().min(1).optional(),
  enabled: z.boolean().default(true),
  /**
   * Trusting a server auto-approves its tools at `read`/`write` risk.
   * Untrusted servers prompt, because an MCP tool is arbitrary remote code —
   * the previous adapter hardcoded `dangerous: false` for all of them.
   */
  trusted: z.boolean().default(false),
  startupTimeoutMs: z.number().int().min(1e3).max(12e4).default(2e4)
}).strict();
var agentSchema = z.object({
  /** Hard ceiling on tool-use rounds in a single turn. */
  maxIterations: z.number().int().min(1).max(500).default(60),
  /** Output tokens per model call. */
  maxTokens: z.number().int().min(256).max(2e5).default(16384),
  temperature: z.number().min(0).max(2).default(0.6),
  /**
   * Fraction of the model's context window the transcript may occupy before
   * compaction kicks in. Leaves room for the system prompt, tool schemas and
   * the response.
   */
  contextBudgetRatio: z.number().min(0.2).max(0.95).default(0.7),
  /** Consecutive rounds with no new tool call before the loop gives up. */
  stallLimit: z.number().int().min(1).max(20).default(4),
  /**
   * Extra iterations granted when the agent is still making genuine progress
   * at the budget limit, as a fraction of `maxIterations`, and how many times
   * that may happen. Bounded, unlike the previous unbounded auto-extension.
   */
  extensionRatio: z.number().min(0).max(1).default(0.5),
  maxExtensions: z.number().int().min(0).max(20).default(4)
}).strict();
var toolsSchema = z.object({
  /** Per-tool-call deadline. Shell commands have their own, lower ceiling. */
  timeoutMs: z.number().int().min(1e3).max(36e5).default(12e4),
  /** Ceiling for `execute_command`. */
  commandTimeoutMs: z.number().int().min(1e3).max(36e5).default(3e5),
  /** Max characters of a tool result handed to the model. */
  maxResultChars: z.number().int().min(1e3).max(5e5).default(3e4),
  /** Tool names auto-approved for the session, e.g. `["git_status"]`. */
  autoApprove: z.array(z.string()).default([]),
  /** Deny-list evaluated before anything else; `execute` blocks all shell use. */
  deny: z.array(z.string()).default([])
}).strict();
var networkSchema = z.object({
  requestTimeoutMs: z.number().int().min(1e3).max(6e5).default(12e4),
  streamIdleTimeoutMs: z.number().int().min(1e3).max(6e5).default(9e4),
  retryAttempts: z.number().int().min(1).max(10).default(3)
}).strict();
var securitySchema = z.object({
  /**
   * Confine all filesystem tools to the workspace root. Disabling this is a
   * deliberate, logged decision — off by default is not an option.
   */
  confineToWorkspace: z.boolean().default(true),
  /** Require the trust prompt on first use of a directory. */
  requireWorkspaceTrust: z.boolean().default(true),
  /** Warn when a file about to be written looks like it contains a secret. */
  warnOnSecretWrite: z.boolean().default(true)
}).strict();
var uiSchema = z.object({
  /** `auto` follows NO_COLOR / TTY detection. */
  color: z.enum(["auto", "always", "never"]).default("auto"),
  showBanner: z.boolean().default(true),
  /** Emit plain text instead of the Ink UI — for CI and dumb terminals. */
  plain: z.boolean().default(false)
}).strict();
var configSchema = z.object({
  provider: z.enum(PROVIDER_IDS).default("ollama"),
  bedrock: bedrockSchema.default({}),
  ollama: ollamaSchema.default({}),
  ollamaCloud: ollamaCloudSchema.default({}),
  gateway: gatewaySchema.default({}),
  jira: jiraSchema.default({}),
  github: githubSchema.default({}),
  azureDevOps: azureDevOpsSchema.default({}),
  mcpServers: z.record(z.string(), mcpServerSchema).default({}),
  agent: agentSchema.default({}),
  tools: toolsSchema.default({}),
  network: networkSchema.default({}),
  security: securitySchema.default({}),
  ui: uiSchema.default({}),
  /** Directory clones land in for workflow git operations. */
  workspacesDir: z.string().trim().min(1).optional()
}).strict();
function configKeyPaths() {
  return collectPaths(configSchema, "");
}
function collectPaths(schema, prefix) {
  const unwrapped = unwrap(schema);
  if (unwrapped instanceof z.ZodObject) {
    const paths = [];
    for (const [key, value] of Object.entries(unwrapped.shape)) {
      paths.push(...collectPaths(value, prefix === "" ? key : `${prefix}.${key}`));
    }
    return paths;
  }
  if (unwrapped instanceof z.ZodRecord) {
    return prefix === "" ? [] : [`${prefix}.<name>`];
  }
  return prefix === "" ? [] : [prefix];
}
function unwrap(schema) {
  let current = schema;
  for (let depth = 0; depth < 10; depth++) {
    if (current instanceof z.ZodDefault) current = current.removeDefault();
    else if (current instanceof z.ZodOptional) current = current.unwrap();
    else if (current instanceof z.ZodNullable) current = current.unwrap();
    else return current;
  }
  return current;
}
function activeModel(config) {
  switch (config.provider) {
    case "bedrock":
      return config.bedrock.model;
    case "ollama":
      return config.ollama.model;
    case "ollama-cloud":
      return config.ollamaCloud.model;
    case "gateway":
      return config.gateway.model ?? "gateway-default";
  }
}
function activeContextWindow(config) {
  switch (config.provider) {
    case "bedrock":
      return config.bedrock.contextWindow;
    case "ollama":
      return config.ollama.numCtx;
    case "ollama-cloud":
      return config.ollamaCloud.numCtx;
    case "gateway":
      return config.gateway.contextWindow;
  }
}
var APP = "ares";
function env(name) {
  const value = process.env[name];
  return value !== void 0 && value.trim() !== "" ? value : void 0;
}
function resolveAppPaths() {
  const override = env("ARES_HOME");
  if (override) {
    return {
      config: join(override, "config"),
      state: join(override, "state"),
      cache: join(override, "cache"),
      logs: join(override, "logs")
    };
  }
  const home = homedir();
  if (process.platform === "win32") {
    const appData = env("APPDATA") ?? join(home, "AppData", "Roaming");
    const localAppData = env("LOCALAPPDATA") ?? join(home, "AppData", "Local");
    return {
      config: join(appData, APP, "config"),
      state: join(appData, APP, "state"),
      cache: join(localAppData, APP, "cache"),
      logs: join(localAppData, APP, "logs")
    };
  }
  if (process.platform === "darwin") {
    const support = join(home, "Library", "Application Support", APP);
    return {
      config: support,
      state: join(support, "state"),
      cache: join(home, "Library", "Caches", APP),
      logs: join(home, "Library", "Logs", APP)
    };
  }
  const xdgConfig = env("XDG_CONFIG_HOME") ?? join(home, ".config");
  const xdgState = env("XDG_STATE_HOME") ?? join(home, ".local", "state");
  const xdgCache = env("XDG_CACHE_HOME") ?? join(home, ".cache");
  return {
    config: join(xdgConfig, APP),
    state: join(xdgState, APP),
    cache: join(xdgCache, APP),
    logs: join(xdgState, APP, "logs")
  };
}

// src/config/store.ts
function createFileConfigStore(logger, directory) {
  const dir = directory ?? resolveAppPaths().config;
  const path = join(dir, "config.json");
  return {
    path,
    async read() {
      const raw = await readJson(path, (error) => {
        logger.error("Configuration file is not valid JSON; ignoring it for this run.", {
          path,
          error
        });
      });
      if (raw === void 0) return {};
      if (typeof raw !== "object" || Array.isArray(raw)) {
        logger.error("Configuration file does not contain a JSON object; ignoring it.", { path });
        return {};
      }
      return raw;
    },
    async write(raw) {
      await writeJsonAtomic(path, raw, { mode: 384 });
    },
    async clear() {
      await removeFile(path);
    }
  };
}
function parseConfig(raw) {
  const result = configSchema.safeParse(raw);
  if (result.success) return result.data;
  throw new AresError("Configuration is invalid.", {
    code: "CONFIG_INVALID",
    hint: `${formatIssues(result.error)}

Fix with \`ares config set <key> <value>\`, or reset with \`ares config reset\`.`,
    context: { issues: result.error.issues.length }
  });
}
function parseConfigLenient(raw, logger) {
  const first = configSchema.safeParse(raw);
  if (first.success) return { config: first.data, dropped: [] };
  const dropped = [];
  const cleaned = structuredClone(raw);
  for (const issue of first.error.issues) {
    if (issue.path.length === 0) continue;
    const path = issue.path.map(String);
    if (deletePath(cleaned, path)) dropped.push(path.join("."));
  }
  const second = configSchema.safeParse(cleaned);
  if (second.success) {
    logger.warn("Dropped invalid configuration keys and applied defaults.", { dropped });
    return { config: second.data, dropped };
  }
  logger.error("Configuration could not be repaired; running with defaults.", {
    issues: formatIssues(second.error)
  });
  return { config: configSchema.parse({}), dropped: [...dropped, "(all)"] };
}
function deletePath(target, path) {
  if (path.length === 0) return false;
  const [head, ...rest] = path;
  if (!(head in target)) return false;
  if (rest.length === 0) {
    delete target[head];
    return true;
  }
  const next = target[head];
  if (typeof next !== "object" || next === null) {
    delete target[head];
    return true;
  }
  return deletePath(next, rest);
}
function formatIssues(error) {
  return error.issues.slice(0, 12).map((issue) => `  \u2022 ${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`).join("\n");
}

// src/kernel/redact.ts
var SENSITIVE_KEY_PATTERN = /(token|secret|password|passwd|pat|apikey|api_key|credential|authorization|auth|cookie|sessionid|private_?key)/i;
var PATTERNS = [
  // Credentials embedded in URLs: https://user:pass@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1$2:***@"],
  // Bearer / Basic auth headers
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***"],
  // Well-known token shapes
  [/\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, "ghp_***"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "github_pat_***"],
  [/\bsk-[A-Za-z0-9]{16,}\b/g, "sk-***"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "xox*-***"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "AKIA***"],
  [/\bASIA[0-9A-Z]{16}\b/g, "ASIA***"],
  // AWS secret access keys appearing as an assignment
  [/\b(aws_secret_access_key\s*[=:]\s*)\S+/gi, "$1***"],
  // JWTs
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "eyJ***"],
  // Atlassian API tokens
  [/\bATATT[A-Za-z0-9_\-=]{20,}\b/g, "ATATT***"],
  // Generic `KEY=value` / `"key": "value"` assignments for sensitive names
  [
    /\b([A-Za-z_][A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|APIKEY|API_KEY|PAT|CREDENTIAL)S?)\s*[=:]\s*["']?([^\s"',}]{6,})["']?/gi,
    "$1=***"
  ]
];
function redactText(input) {
  if (input.length === 0) return input;
  let output = input;
  for (const [pattern, replacement] of PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}
function isSensitiveKey(key) {
  return SENSITIVE_KEY_PATTERN.test(key);
}
function redactValue(value, seen = /* @__PURE__ */ new WeakSet()) {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, seen));
  if (value instanceof Error) return { name: value.name, message: redactText(value.message) };
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    output[key] = isSensitiveKey(key) ? maskPreservingShape(item) : redactValue(item, seen);
  }
  return output;
}
function maskSecret(value) {
  if (value.length === 0) return "(empty)";
  if (value.length <= 8) return "***";
  return `***${value.slice(-4)}`;
}
function maskPreservingShape(value) {
  if (typeof value === "string") return maskSecret(value);
  if (value === void 0 || value === null) return value;
  return "***";
}

// src/config/service.ts
function createConfigService(store, logger) {
  let cache;
  let providerOverridden = false;
  const validPaths = new Set(configKeyPaths());
  async function loadInternal(force) {
    if (!force && cache) return cache;
    const raw = await store.read();
    const { config } = parseConfigLenient(raw, logger);
    const hasExplicitProvider = raw["provider"] !== void 0 || providerOverridden;
    cache = hasExplicitProvider ? config : applyEnvironmentOverrides(config);
    return cache;
  }
  return {
    storePath: store.path,
    load: () => loadInternal(false),
    reload: () => loadInternal(true),
    async get(path) {
      assertKnownPath(path, validPaths);
      const config = await loadInternal(false);
      return readPath(config, splitPath(path));
    },
    async set(path, value) {
      assertKnownPath(path, validPaths);
      const raw = await store.read();
      const candidate = structuredClone(raw);
      writePath(candidate, splitPath(path), value);
      try {
        parseConfig(candidate);
      } catch (error) {
        throw new AresError(`Cannot set ${path}: the resulting configuration is invalid.`, {
          code: "CONFIG_INVALID",
          hint: error instanceof AresError ? error.hint : void 0,
          cause: error
        });
      }
      await store.write(candidate);
      cache = void 0;
      if (path === "provider") providerOverridden = true;
      logger.debug("Configuration updated.", { path, sensitive: isSensitiveKey(path) });
    },
    async unset(path) {
      assertKnownPath(path, validPaths);
      const raw = await store.read();
      const candidate = structuredClone(raw);
      if (!deletePath2(candidate, splitPath(path))) return;
      parseConfig(candidate);
      await store.write(candidate);
      cache = void 0;
    },
    async reset() {
      await store.clear();
      cache = void 0;
      logger.info("Configuration reset to defaults.");
    },
    async redactedSnapshot() {
      const config = await loadInternal(false);
      return maskDeep(config);
    }
  };
}
function splitPath(path) {
  const parts = path.split(".").filter((part) => part !== "");
  if (parts.length === 0) throw invalidArgument("A configuration key is required.");
  return parts;
}
function assertKnownPath(path, validPaths) {
  if (validPaths.has(path)) return;
  const parts = path.split(".");
  if (parts[0] === "mcpServers" && parts.length >= 2) return;
  const isPrefix = [...validPaths].some((known) => known.startsWith(`${path}.`));
  if (isPrefix) return;
  const suggestion = closestMatch(path, validPaths);
  throw invalidArgument(
    `Unknown configuration key: ${path}`,
    suggestion !== void 0 ? `Did you mean \`${suggestion}\`? Run \`ares config keys\` for the full list.` : "Run `ares config keys` to list every valid key."
  );
}
function closestMatch(input, candidates) {
  let best;
  let bestScore = Number.POSITIVE_INFINITY;
  const threshold = Math.max(2, Math.floor(input.length / 3));
  for (const candidate of candidates) {
    const score = editDistance(input, candidate);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return bestScore <= threshold ? best : void 0;
}
function editDistance(a, b) {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost
      );
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}
function readPath(source, path) {
  let current = source;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return void 0;
    current = current[key];
  }
  return current;
}
function writePath(target, path, value) {
  let current = target;
  for (let index = 0; index < path.length - 1; index++) {
    const key = path[index];
    const next = current[key];
    if (typeof next !== "object" || next === null || Array.isArray(next)) {
      current[key] = {};
    }
    current = current[key];
  }
  current[path[path.length - 1]] = value;
}
function deletePath2(target, path) {
  let current = target;
  for (let index = 0; index < path.length - 1; index++) {
    const next = current[path[index]];
    if (typeof next !== "object" || next === null) return false;
    current = next;
  }
  const leaf = path[path.length - 1];
  if (!(leaf in current)) return false;
  delete current[leaf];
  return true;
}
function maskDeep(value) {
  if (Array.isArray(value)) return value.map(maskDeep);
  if (typeof value !== "object" || value === null) return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveKey(key)) {
      output[key] = typeof item === "string" ? maskSecret(item) : item === void 0 ? item : "***";
    } else {
      output[key] = maskDeep(item);
    }
  }
  return output;
}
function coerceConfigValue(path, raw) {
  const target = resolveSchemaAt(configSchema, path.split("."));
  if (!target) {
    return raw;
  }
  if (target instanceof z.ZodBoolean) {
    const normalised = raw.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(normalised)) return true;
    if (["false", "0", "no", "off"].includes(normalised)) return false;
    throw invalidArgument(`${path} expects a boolean.`, "Use true or false.");
  }
  if (target instanceof z.ZodNumber) {
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed)) throw invalidArgument(`${path} expects a number.`);
    return parsed;
  }
  if (target instanceof z.ZodArray || target instanceof z.ZodObject || target instanceof z.ZodRecord) {
    try {
      return JSON.parse(raw);
    } catch {
      if (target instanceof z.ZodArray) {
        return raw.split(",").map((part) => part.trim()).filter((part) => part !== "");
      }
      throw invalidArgument(`${path} expects JSON.`, `Example: ares config set ${path} '{"key":"value"}'`);
    }
  }
  return raw;
}
function resolveSchemaAt(schema, path) {
  let current = unwrapSchema(schema);
  for (const key of path) {
    if (current instanceof z.ZodObject) {
      const next = current.shape[key];
      if (!next) return void 0;
      current = unwrapSchema(next);
      continue;
    }
    if (current instanceof z.ZodRecord) {
      current = unwrapSchema(current.valueSchema);
      continue;
    }
    return void 0;
  }
  return current;
}
function unwrapSchema(schema) {
  let current = schema;
  for (let depth = 0; depth < 10; depth++) {
    if (current instanceof z.ZodDefault) current = current.removeDefault();
    else if (current instanceof z.ZodOptional) current = current.unwrap();
    else if (current instanceof z.ZodNullable) current = current.unwrap();
    else if (current instanceof z.ZodEffects) current = current.innerType();
    else return current;
  }
  return current;
}
function applyEnvironmentOverrides(config) {
  let result = config;
  const useBedrock = process.env["ARES_CODE_USE_BEDROCK"];
  if (useBedrock === "1" || useBedrock?.toLowerCase() === "true") {
    result = { ...result, provider: "bedrock" };
  }
  const region = process.env["AWS_REGION"] ?? process.env["AWS_DEFAULT_REGION"];
  if (region !== void 0 && region.trim() !== "") {
    result = { ...result, bedrock: { ...result.bedrock, region: region.trim() } };
  }
  return result;
}
var LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "silent"];
var RANK = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  silent: 100
};
var FileSink = class {
  constructor(path) {
    this.path = path;
  }
  #tail = Promise.resolve();
  #broken = false;
  write(line) {
    if (this.#broken) return;
    this.#tail = this.#tail.then(async () => {
      await ensureDir(dirname(this.path), 448);
      await appendFile(this.path, line, { encoding: "utf8", mode: 384 });
    }).catch(() => {
      this.#broken = true;
    });
  }
  flush() {
    return this.#tail;
  }
};
var StructuredLogger = class _StructuredLogger {
  constructor(consoleRank, fileRank, sink, base) {
    this.consoleRank = consoleRank;
    this.fileRank = fileRank;
    this.sink = sink;
    this.base = base;
  }
  trace(message, fields) {
    this.#emit("trace", message, fields);
  }
  debug(message, fields) {
    this.#emit("debug", message, fields);
  }
  info(message, fields) {
    this.#emit("info", message, fields);
  }
  warn(message, fields) {
    this.#emit("warn", message, fields);
  }
  error(message, fields) {
    this.#emit("error", message, fields);
  }
  child(fields) {
    return new _StructuredLogger(this.consoleRank, this.fileRank, this.sink, {
      ...this.base,
      ...fields
    });
  }
  flush() {
    return this.sink?.flush() ?? Promise.resolve();
  }
  #emit(level, message, fields) {
    const rank = RANK[level];
    const toConsole = rank >= this.consoleRank;
    const toFile = this.sink !== void 0 && rank >= this.fileRank;
    if (!toConsole && !toFile) return;
    const safeMessage = redactText(message);
    const merged = fields ? { ...this.base, ...fields } : this.base;
    const safeFields = redactValue(merged);
    if (toConsole) {
      process.stderr.write(`${formatForConsole(level, safeMessage, safeFields)}
`);
    }
    if (toFile && this.sink) {
      this.sink.write(
        `${JSON.stringify({ ts: (/* @__PURE__ */ new Date()).toISOString(), level, msg: safeMessage, ...safeFields })}
`
      );
    }
  }
};
function formatForConsole(level, message, fields) {
  const keys = Object.keys(fields);
  const suffix = keys.length === 0 ? "" : ` ${keys.map((k) => `${k}=${compact(fields[k])}`).join(" ")}`;
  return `[ares:${level}] ${message}${suffix}`;
}
function compact(value) {
  if (value === null || value === void 0) return String(value);
  const text2 = typeof value === "string" ? value : JSON.stringify(value);
  if (text2 === void 0) return String(value);
  return text2.length > 200 ? `${text2.slice(0, 200)}\u2026` : text2;
}
function createLogger(options = {}) {
  const consoleRank = RANK[options.consoleLevel ?? "warn"];
  const fileLevel = options.fileLevel ?? "info";
  const sink = fileLevel === "silent" ? void 0 : new FileSink(options.filePath ?? join(resolveAppPaths().logs, "ares.jsonl"));
  return new StructuredLogger(consoleRank, RANK[fileLevel], sink, {});
}
function loggerOptionsFromEnv(overrides = {}) {
  const raw = process.env["ARES_LOG_LEVEL"]?.toLowerCase();
  const fromEnv = LOG_LEVELS.includes(raw ?? "") ? raw : void 0;
  const verbose = fromEnv === "trace" || fromEnv === "debug";
  return {
    consoleLevel: overrides.consoleLevel ?? fromEnv ?? "warn",
    fileLevel: overrides.fileLevel ?? (verbose ? fromEnv : "info"),
    ...overrides.filePath !== void 0 ? { filePath: overrides.filePath } : {}
  };
}

// src/domain/stream.ts
var textDelta = (text2) => ({ type: "text_delta", text: text2 });
var toolUseStart = (id, name) => ({
  type: "tool_use_start",
  id,
  name
});
var toolUseDelta = (id, partialJson) => ({
  type: "tool_use_delta",
  id,
  partialJson
});
var toolUseEnd = (id) => ({ type: "tool_use_end", id });
var messageEnd = (stopReason, usage2) => ({
  type: "message_end",
  stopReason,
  ...usage2 !== void 0 ? { usage: usage2 } : {}
});

// src/llm/providers/bedrock.ts
var BedrockProvider = class {
  constructor(options) {
    this.options = options;
    this.model = options.model;
    this.contextWindow = options.contextWindow;
    this.#client = new BedrockRuntimeClient({
      region: options.region,
      maxAttempts: options.retryAttempts,
      requestHandler: { requestTimeout: options.requestTimeoutMs },
      ...options.profile !== void 0 ? { profile: options.profile } : {}
    });
  }
  id = "bedrock";
  model;
  contextWindow;
  reportsUsage = true;
  #client;
  async *stream(request) {
    const command = new ConverseStreamCommand({
      modelId: this.model,
      messages: toBedrockMessages(request),
      ...request.systemPrompt !== "" ? { system: [{ text: request.systemPrompt }] } : {},
      ...request.tools.length > 0 ? { toolConfig: { tools: request.tools.map(toBedrockTool) } } : {},
      inferenceConfig: { maxTokens: request.maxTokens, temperature: request.temperature }
    });
    let response;
    try {
      response = await this.#client.send(command, { abortSignal: request.signal });
    } catch (error) {
      throw classifyBedrockError(error, this.model, this.options.region);
    }
    if (!response.stream) {
      throw providerError("Bedrock returned no response stream.", "PROVIDER_PROTOCOL");
    }
    let activeToolUseId;
    let sawToolCall = false;
    let stopReason;
    let usage2;
    try {
      for await (const event of response.stream) {
        if (request.signal.aborted) break;
        if (event.contentBlockStart?.start?.toolUse) {
          const { toolUseId, name } = event.contentBlockStart.start.toolUse;
          if (toolUseId !== void 0 && name !== void 0) {
            activeToolUseId = toolUseId;
            sawToolCall = true;
            yield toolUseStart(toolUseId, name);
          }
          continue;
        }
        const delta = event.contentBlockDelta?.delta;
        if (delta?.text !== void 0 && delta.text !== "") {
          yield textDelta(delta.text);
          continue;
        }
        if (delta?.toolUse?.input !== void 0 && activeToolUseId !== void 0) {
          yield toolUseDelta(activeToolUseId, delta.toolUse.input);
          continue;
        }
        if (event.contentBlockStop !== void 0) {
          if (activeToolUseId !== void 0) {
            yield toolUseEnd(activeToolUseId);
            activeToolUseId = void 0;
          }
          continue;
        }
        if (event.messageStop !== void 0) {
          stopReason = mapStopReason(event.messageStop.stopReason);
          continue;
        }
        if (event.metadata?.usage !== void 0) {
          usage2 = {
            inputTokens: event.metadata.usage.inputTokens ?? 0,
            outputTokens: event.metadata.usage.outputTokens ?? 0,
            ...event.metadata.usage.cacheReadInputTokens !== void 0 ? { cacheReadTokens: event.metadata.usage.cacheReadInputTokens } : {}
          };
          continue;
        }
        const fault = event.internalServerException ?? event.modelStreamErrorException ?? event.validationException ?? event.throttlingException ?? event.serviceUnavailableException;
        if (fault !== void 0) {
          throw providerError(
            `Bedrock stream error: ${fault.message ?? "unknown"}`,
            event.throttlingException !== void 0 ? "PROVIDER_RATE_LIMIT" : "PROVIDER_UNAVAILABLE",
            { retryable: true, cause: fault }
          );
        }
      }
    } catch (error) {
      if (request.signal.aborted) return;
      throw classifyBedrockError(error, this.model, this.options.region);
    }
    if (activeToolUseId !== void 0) yield toolUseEnd(activeToolUseId);
    yield messageEnd(stopReason ?? (sawToolCall ? "tool_use" : "end_turn"), usage2);
  }
  async healthCheck(signal) {
    const command = new ConverseStreamCommand({
      modelId: this.model,
      messages: [{ role: "user", content: [{ text: "ping" }] }],
      inferenceConfig: { maxTokens: 1 }
    });
    try {
      const response = await this.#client.send(command, { abortSignal: signal });
      if (response.stream) {
        for await (const _event of response.stream) break;
      }
      return { ok: true, detail: `Model access confirmed in ${this.options.region}.` };
    } catch (error) {
      const classified = classifyBedrockError(error, this.model, this.options.region);
      return {
        ok: false,
        detail: classified.hint ? `${classified.message} ${classified.hint}` : classified.message
      };
    }
  }
};
var asDocument = (value) => value;
function toBedrockTool(spec) {
  return {
    toolSpec: {
      name: spec.name,
      description: spec.description,
      inputSchema: { json: asDocument(spec.inputSchema) }
    }
  };
}
function toBedrockMessages(request) {
  const output = [];
  for (const message of request.messages) {
    const content = [];
    for (const block of message.content) {
      if (isText(block)) {
        if (block.text !== "") content.push({ text: block.text });
      } else if (isToolUse(block)) {
        content.push({
          toolUse: { toolUseId: block.id, name: block.name, input: asDocument(block.input) }
        });
      } else if (isToolResult(block)) {
        content.push({
          toolResult: {
            toolUseId: block.toolUseId,
            content: [{ text: block.content === "" ? "(no output)" : block.content }],
            status: block.isError ? "error" : "success"
          }
        });
      }
    }
    if (content.length > 0) output.push({ role: message.role, content });
  }
  return output;
}
function mapStopReason(reason) {
  switch (reason) {
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "stop_sequence":
      return "stop_sequence";
    default:
      return "end_turn";
  }
}
function classifyBedrockError(error, model, region) {
  const name = error?.name ?? "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "AccessDeniedException" || message.includes("don't have access to the model")) {
    return providerError(`Access denied for model "${model}" in ${region}.`, "PROVIDER_AUTH", {
      hint: "Request model access in the AWS console under Bedrock \u2192 Model access, and confirm your IAM policy allows bedrock:InvokeModelWithResponseStream.",
      cause: error
    });
  }
  if (name === "ExpiredTokenException" || name === "UnrecognizedClientException" || name === "CredentialsProviderError" || message.includes("Could not load credentials")) {
    return providerError("AWS credentials are missing or expired.", "PROVIDER_AUTH", {
      hint: "Refresh them (e.g. `aws sso login`) and verify with `aws sts get-caller-identity`. Set a profile with `ares config set bedrock.profile <name>`.",
      cause: error
    });
  }
  if (name === "ThrottlingException" || name === "TooManyRequestsException") {
    return providerError("Bedrock is throttling requests.", "PROVIDER_RATE_LIMIT", {
      hint: "Retrying with backoff. Consider requesting a quota increase for this model.",
      retryable: true,
      cause: error
    });
  }
  if (name === "ValidationException") {
    return providerError(`Bedrock rejected the request: ${message}`, "PROVIDER_PROTOCOL", {
      hint: "This usually means the model id is wrong for the region, or maxTokens exceeds the model limit.",
      cause: error
    });
  }
  if (name === "ResourceNotFoundException") {
    return providerError(`Model "${model}" does not exist in ${region}.`, "PROVIDER_PROTOCOL", {
      hint: "Check the model id, including the regional inference-profile prefix (e.g. `us.`).",
      cause: error
    });
  }
  if (name === "AbortError") {
    return providerError("Bedrock request was cancelled.", "PROVIDER_TIMEOUT", { cause: error });
  }
  return providerError(`Bedrock request failed: ${message}`, "PROVIDER_UNAVAILABLE", {
    retryable: true,
    cause: error
  });
}

// src/kernel/async.ts
var Deferred = class {
  promise;
  #resolve;
  #reject;
  #settled = false;
  constructor() {
    this.promise = new Promise((resolve2, reject) => {
      this.#resolve = resolve2;
      this.#reject = reject;
    });
  }
  get settled() {
    return this.#settled;
  }
  resolve(value) {
    if (this.#settled) return;
    this.#settled = true;
    this.#resolve(value);
  }
  reject(reason) {
    if (this.#settled) return;
    this.#settled = true;
    this.#reject(reason);
  }
};
function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve2, reject) => {
    const timer = setTimeout(finish, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError("Wait"));
    };
    function finish() {
      signal?.removeEventListener("abort", onAbort);
      resolve2();
    }
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
function timeoutReason(timeoutMs) {
  const reason = new Error(`Deadline of ${timeoutMs}ms exceeded`);
  reason.name = "TimeoutError";
  return reason;
}
function withDeadline(timeoutMs, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(timeoutReason(timeoutMs));
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  };
}
async function withTimeout(timeoutMs, task, label = "Operation", signal) {
  const deadline = withDeadline(timeoutMs, signal);
  try {
    return await task(deadline.signal);
  } catch (error) {
    if (deadline.signal.aborted && !(signal?.aborted ?? false)) {
      throw new AresError(`${label} timed out after ${formatDuration(timeoutMs)}.`, {
        code: "PROVIDER_TIMEOUT",
        hint: "Retry, or raise the timeout with `ares config set network.requestTimeoutMs <ms>`.",
        cause: error,
        retryable: true
      });
    }
    throw error;
  } finally {
    deadline.dispose();
  }
}
async function retry(operation, options = {}) {
  const attempts = Math.max(1, options.attempts ?? 3);
  const base = options.baseDelayMs ?? 500;
  const max = options.maxDelayMs ?? 15e3;
  const isRetryable = options.isRetryable ?? ((error) => error.retryable);
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    options.signal?.throwIfAborted();
    try {
      return await operation(attempt);
    } catch (thrown) {
      const error = toAresError(thrown);
      last = error;
      if (error.code === "AGENT_ABORTED" || (options.signal?.aborted ?? false)) throw error;
      if (attempt === attempts || !isRetryable(error, attempt)) throw error;
      const backoff = Math.min(max, base * 2 ** (attempt - 1));
      const delay = Math.floor(Math.random() * backoff);
      options.onRetry?.(error, attempt, delay);
      await sleep(delay, options.signal);
    }
  }
  throw last ?? new AresError("Retry loop exited unexpectedly.", { code: "INTERNAL" });
}
function formatDuration(ms) {
  if (ms < 1e3) return `${ms}ms`;
  const seconds = ms / 1e3;
  if (seconds < 60) return `${seconds % 1 === 0 ? seconds : seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

// src/llm/http.ts
var RETRYABLE_STATUS = /* @__PURE__ */ new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
async function httpRequest(options) {
  return retry(
    async () => {
      const deadline = withDeadline(options.timeoutMs, options.signal);
      let response;
      try {
        response = await fetch(options.url, {
          method: options.method ?? "GET",
          ...options.headers !== void 0 ? { headers: options.headers } : {},
          ...options.body !== void 0 ? { body: options.body } : {},
          signal: deadline.signal
        });
      } catch (thrown) {
        deadline.dispose();
        throw classifyNetworkError(thrown, options);
      }
      if (!response.ok) {
        deadline.dispose();
        throw await classifyHttpError(response, options);
      }
      return response;
    },
    {
      attempts: options.attempts ?? 3,
      signal: options.signal,
      ...options.onRetry !== void 0 ? { onRetry: options.onRetry } : {}
    }
  );
}
function classifyNetworkError(thrown, options) {
  const error = toAresError(thrown);
  if (error.code === "PROVIDER_TIMEOUT") return error;
  if (options.signal.aborted) return error;
  const cause = thrown instanceof Error ? thrown : void 0;
  const systemCode = cause?.cause?.code;
  if (systemCode === "ECONNREFUSED") {
    return providerError(`${options.label} is not reachable at ${hostOf(options.url)}.`, "PROVIDER_UNAVAILABLE", {
      hint: "Is the service running? For local Ollama, start it with `ollama serve`.",
      cause: thrown,
      retryable: false
    });
  }
  if (systemCode === "ENOTFOUND" || systemCode === "EAI_AGAIN") {
    return providerError(`Cannot resolve ${hostOf(options.url)}.`, "PROVIDER_UNAVAILABLE", {
      hint: "Check the configured base URL and your DNS/network connection.",
      cause: thrown,
      retryable: systemCode === "EAI_AGAIN"
    });
  }
  if (systemCode === "CERT_HAS_EXPIRED" || systemCode?.startsWith("UNABLE_TO_VERIFY")) {
    return providerError(`TLS verification failed for ${hostOf(options.url)}.`, "PROVIDER_UNAVAILABLE", {
      hint: "The endpoint presented an untrusted certificate. Verify the URL before proceeding.",
      cause: thrown
    });
  }
  return providerError(`${options.label} request failed: ${error.message}`, "PROVIDER_UNAVAILABLE", {
    cause: thrown,
    retryable: true
  });
}
async function classifyHttpError(response, options) {
  const detail = truncate(await safeText(response), 400);
  const status2 = response.status;
  if (status2 === 401 || status2 === 403) {
    return providerError(`${options.label} rejected the credentials (HTTP ${status2}).`, "PROVIDER_AUTH", {
      hint: authHint(options.label),
      context: { status: status2, detail }
    });
  }
  if (status2 === 404) {
    return providerError(`${options.label} endpoint or model not found (HTTP 404).`, "PROVIDER_PROTOCOL", {
      hint: "Check the configured model id and base URL.",
      context: { status: status2, detail }
    });
  }
  if (status2 === 429) {
    const retryAfter = response.headers.get("retry-after");
    return providerError(`${options.label} rate limit reached.`, "PROVIDER_RATE_LIMIT", {
      hint: retryAfter ? `The service asked to wait ${retryAfter}s.` : "Retrying with backoff.",
      retryable: true,
      context: { status: status2, detail }
    });
  }
  return providerError(`${options.label} returned HTTP ${status2}. ${detail}`, "PROVIDER_UNAVAILABLE", {
    retryable: RETRYABLE_STATUS.has(status2),
    context: { status: status2 }
  });
}
function authHint(label) {
  if (label.includes("Ollama Cloud")) return "Set a key with `ares config set ollamaCloud.apiKey <KEY>`.";
  if (label.includes("Gateway")) return "Set a key with `ares config set gateway.apiKey <KEY>`.";
  return "Verify the configured credentials for this provider.";
}
async function safeText(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}
function truncate(text2, max) {
  const collapsed = text2.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? `${collapsed.slice(0, max)}\u2026` : collapsed;
}
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
async function* readLines(response, options) {
  const body = response.body;
  if (!body) {
    throw providerError("The provider returned an empty response body.", "PROVIDER_PROTOCOL");
  }
  const maxLineBytes = options.maxLineBytes ?? 32 * 1024 * 1024;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (; ; ) {
      const chunk = await raceIdle(reader.read(), options.idleTimeoutMs, options.signal);
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length > maxLineBytes) {
        throw providerError(
          "The provider sent an unreasonably large response without a line break.",
          "PROVIDER_PROTOCOL",
          { hint: "This usually means the endpoint is not a streaming API." }
        );
      }
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        yield line.endsWith("\r") ? line.slice(0, -1) : line;
        newlineIndex = buffer.indexOf("\n");
      }
    }
    const tail = buffer + decoder.decode();
    if (tail.trim() !== "") yield tail;
  } finally {
    await reader.cancel().catch(() => {
    });
  }
}
async function raceIdle(operation, idleTimeoutMs, signal) {
  let timer;
  const idle = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(
        providerError(`The provider stopped sending data for ${idleTimeoutMs}ms.`, "PROVIDER_TIMEOUT", {
          hint: "Raise `network.streamIdleTimeoutMs` if your model needs longer to produce the first token.",
          retryable: true
        })
      );
    }, idleTimeoutMs);
    timer.unref?.();
  });
  const aborted = new Promise((_, reject) => {
    if (signal.aborted) {
      reject(toAresError(signal.reason ?? new Error("Aborted")));
      return;
    }
    signal.addEventListener("abort", () => reject(toAresError(signal.reason ?? new Error("Aborted"))), {
      once: true
    });
  });
  try {
    return await Promise.race([operation, idle, aborted]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function parseSseData(line) {
  if (line === "" || line.startsWith(":")) return void 0;
  if (!line.startsWith("data:")) return void 0;
  const payload = line.slice(5).trim();
  return payload === "" ? void 0 : payload;
}

// src/llm/providers/gateway.ts
var GatewayProvider = class {
  constructor(options) {
    this.options = options;
    this.model = options.model ?? "gateway-default";
    this.contextWindow = options.contextWindow;
  }
  id = "gateway";
  model;
  contextWindow;
  reportsUsage = true;
  async *stream(request) {
    const response = await httpRequest({
      url: `${this.options.baseUrl}/stream`,
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(this.#buildBody(request)),
      signal: request.signal,
      timeoutMs: this.options.requestTimeoutMs,
      attempts: this.options.retryAttempts,
      label: "Gateway",
      onRetry: (error, attempt, delayMs) => this.options.logger.warn("Retrying gateway request.", { attempt, delayMs, reason: error.message })
    });
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json") && !contentType.includes("stream")) {
      yield* this.#emitNonStreaming(await response.json());
      return;
    }
    const activeTools = /* @__PURE__ */ new Set();
    let currentToolId;
    let sawToolCall = false;
    let stopReason;
    let usage2;
    let sawAnyFrame = false;
    for await (const line of readLines(response, {
      signal: request.signal,
      idleTimeoutMs: this.options.streamIdleTimeoutMs
    })) {
      const payload = contentType.includes("event-stream") ? parseSseData(line) : line.trim();
      if (payload === void 0 || payload === "") continue;
      if (payload === "[DONE]") break;
      let frame;
      try {
        frame = JSON.parse(payload);
      } catch {
        this.options.logger.debug("Discarding unparseable gateway frame.", {
          preview: payload.slice(0, 120)
        });
        continue;
      }
      sawAnyFrame = true;
      if (frame.error !== void 0) {
        const message = typeof frame.error === "string" ? frame.error : frame.error.message ?? "unknown";
        throw providerError(`Gateway error: ${message}`, "PROVIDER_UNAVAILABLE", { retryable: true });
      }
      if (frame.output !== void 0) {
        yield* this.#emitNonStreaming(frame);
        return;
      }
      const start = frame.contentBlockStart?.start?.toolUse;
      if (start?.toolUseId !== void 0 && start.name !== void 0) {
        currentToolId = start.toolUseId;
        activeTools.add(start.toolUseId);
        sawToolCall = true;
        yield toolUseStart(start.toolUseId, start.name);
        continue;
      }
      const delta = frame.contentBlockDelta?.delta;
      if (delta?.text !== void 0 && delta.text !== "") {
        yield textDelta(delta.text);
        continue;
      }
      if (delta?.toolUse?.input !== void 0 && currentToolId !== void 0) {
        yield toolUseDelta(currentToolId, delta.toolUse.input);
        continue;
      }
      if (frame.contentBlockStop !== void 0 && currentToolId !== void 0) {
        yield toolUseEnd(currentToolId);
        activeTools.delete(currentToolId);
        currentToolId = void 0;
        continue;
      }
      if (frame.messageStop !== void 0) {
        stopReason = mapStopReason2(frame.messageStop.stopReason);
        continue;
      }
      if (frame.metadata?.usage !== void 0) {
        usage2 = {
          inputTokens: frame.metadata.usage.inputTokens ?? 0,
          outputTokens: frame.metadata.usage.outputTokens ?? 0
        };
      }
    }
    for (const id of activeTools) yield toolUseEnd(id);
    if (!sawAnyFrame) {
      throw providerError("The gateway returned no usable data.", "PROVIDER_PROTOCOL", {
        hint: `Verify that ${this.options.baseUrl}/stream implements the expected protocol.`
      });
    }
    yield messageEnd(stopReason ?? (sawToolCall ? "tool_use" : "end_turn"), usage2);
  }
  async healthCheck(signal) {
    try {
      const response = await httpRequest({
        url: `${this.options.baseUrl}/health`,
        headers: this.#headers(),
        signal,
        timeoutMs: Math.min(this.options.requestTimeoutMs, 1e4),
        attempts: 1,
        label: "Gateway"
      });
      const body = await response.json().catch(() => ({}));
      const parts = [body.model, body.region].filter((part) => typeof part === "string");
      return {
        ok: true,
        detail: parts.length > 0 ? `Reachable (${parts.join(", ")}).` : "Reachable."
      };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }
  #headers() {
    const headers = {
      "content-type": "application/json",
      accept: "text/event-stream, application/x-ndjson, application/json"
    };
    if (this.options.apiKey !== void 0 && this.options.apiKey !== "") {
      headers["authorization"] = `Bearer ${this.options.apiKey}`;
    }
    return headers;
  }
  #buildBody(request) {
    return {
      ...this.options.model !== void 0 ? { model: this.options.model } : {},
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content.flatMap(toWireBlock)
      })),
      ...request.systemPrompt !== "" ? { system: [{ text: request.systemPrompt }] } : {},
      ...request.tools.length > 0 ? { toolConfig: { tools: request.tools.map(toGatewayTool) } } : {},
      inferenceConfig: { maxTokens: request.maxTokens, temperature: request.temperature }
    };
  }
  /** Convert a complete (non-streaming) Converse response into stream events. */
  async *#emitNonStreaming(body) {
    const frame = body;
    const blocks = frame.output?.message?.content ?? [];
    let sawToolCall = false;
    for (const block of blocks) {
      if (typeof block.text === "string" && block.text !== "") {
        yield textDelta(block.text);
      }
      const call = block.toolUse;
      if (call?.toolUseId !== void 0 && call.name !== void 0) {
        sawToolCall = true;
        yield toolUseStart(call.toolUseId, call.name);
        yield toolUseDelta(call.toolUseId, JSON.stringify(call.input ?? {}));
        yield toolUseEnd(call.toolUseId);
      }
    }
    const usage2 = frame.usage !== void 0 ? { inputTokens: frame.usage.inputTokens ?? 0, outputTokens: frame.usage.outputTokens ?? 0 } : void 0;
    yield messageEnd(mapStopReason2(frame.stopReason) ?? (sawToolCall ? "tool_use" : "end_turn"), usage2);
  }
};
function toGatewayTool(spec) {
  return {
    toolSpec: { name: spec.name, description: spec.description, inputSchema: { json: spec.inputSchema } }
  };
}
function toWireBlock(block) {
  if (isText(block)) return block.text === "" ? [] : [{ text: block.text }];
  if (isToolUse(block)) {
    return [{ toolUse: { toolUseId: block.id, name: block.name, input: block.input } }];
  }
  if (isToolResult(block)) {
    return [
      {
        toolResult: {
          toolUseId: block.toolUseId,
          content: [{ text: block.content === "" ? "(no output)" : block.content }],
          status: block.isError ? "error" : "success"
        }
      }
    ];
  }
  return [];
}
function mapStopReason2(reason) {
  switch (reason) {
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "stop_sequence":
      return "stop_sequence";
    default:
      return "end_turn";
  }
}
var OllamaProvider = class {
  constructor(options) {
    this.options = options;
    this.id = options.id;
    this.model = options.model;
    this.contextWindow = options.numCtx;
    this.#label = options.id === "ollama" ? "Ollama" : "Ollama Cloud";
    if (options.id === "ollama-cloud" && (options.apiKey ?? "") === "") {
      throw providerError("Ollama Cloud requires an API key.", "PROVIDER_AUTH", {
        hint: "Set one with `ares config set ollamaCloud.apiKey <KEY>` (create it at ollama.com)."
      });
    }
  }
  id;
  model;
  contextWindow;
  reportsUsage = true;
  #label;
  async *stream(request) {
    const response = await httpRequest({
      url: `${this.options.baseUrl}/api/chat`,
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(this.#buildBody(request, true)),
      signal: request.signal,
      timeoutMs: this.options.requestTimeoutMs,
      attempts: this.options.retryAttempts,
      label: this.#label,
      onRetry: (error, attempt, delayMs) => this.options.logger.warn("Retrying Ollama request.", {
        attempt,
        delayMs,
        reason: error.message
      })
    });
    let sawToolCall = false;
    let emittedText = false;
    let ended = false;
    let accumulatedContent = "";
    for await (const line of readLines(response, {
      signal: request.signal,
      idleTimeoutMs: this.options.streamIdleTimeoutMs
    })) {
      if (line.trim() === "") continue;
      let chunk;
      try {
        chunk = JSON.parse(line);
      } catch {
        this.options.logger.debug("Discarding unparseable Ollama stream line.", {
          preview: line.slice(0, 120)
        });
        continue;
      }
      if (chunk.error !== void 0 && chunk.error !== "") {
        const notFound = chunk.error.includes("not found");
        throw providerError(`${this.#label} error: ${chunk.error}`, "PROVIDER_PROTOCOL", {
          hint: notFound ? `Pull the model first: \`ollama pull ${this.model}\`.` : void 0
        });
      }
      const toolCalls = chunk.message?.tool_calls ?? [];
      for (const call of toolCalls) {
        const name = call.function?.name;
        if (name === void 0 || name === "") continue;
        sawToolCall = true;
        const id = `call_${randomUUID()}`;
        const argumentsJson = safeStringify(call.function?.arguments ?? {});
        yield toolUseStart(id, name);
        yield toolUseDelta(id, argumentsJson);
        yield toolUseEnd(id);
      }
      const content = chunk.message?.content;
      if (content !== void 0 && content !== "") {
        accumulatedContent += content;
        if (!sawToolCall) {
          emittedText = true;
          yield textDelta(content);
        }
      }
      if (chunk.done === true) {
        ended = true;
        if (!sawToolCall && accumulatedContent.trim() !== "") {
          const extracted = extractAllToolCallsFromContent(accumulatedContent);
          if (extracted.length > 0) {
            sawToolCall = true;
            for (const call of extracted) {
              const id = `call_${randomUUID()}`;
              yield toolUseStart(id, call.name);
              yield toolUseDelta(id, safeStringify(call.arguments));
              yield toolUseEnd(id);
            }
          }
        }
        yield messageEnd(this.#stopReason(chunk, sawToolCall), {
          inputTokens: chunk.prompt_eval_count ?? 0,
          outputTokens: chunk.eval_count ?? 0
        });
      }
    }
    if (!ended) {
      this.options.logger.warn("Ollama stream ended without a completion marker.", {
        emittedText,
        sawToolCall
      });
      yield messageEnd(sawToolCall ? "tool_use" : "end_turn");
    }
  }
  async healthCheck(signal) {
    try {
      const response = await httpRequest({
        url: `${this.options.baseUrl}/api/tags`,
        headers: this.#headers(),
        signal,
        timeoutMs: Math.min(this.options.requestTimeoutMs, 1e4),
        attempts: 1,
        label: this.#label
      });
      const body = await response.json();
      const models2 = (body.models ?? []).map((entry) => entry.name).filter((name) => typeof name === "string");
      if (models2.length > 0 && !models2.some((name) => matchesModel(name, this.model))) {
        return {
          ok: false,
          detail: `Reachable, but model "${this.model}" is not available.`,
          models: models2
        };
      }
      return { ok: true, detail: `Reachable at ${this.options.baseUrl}.`, models: models2 };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }
  #headers() {
    const headers = { "content-type": "application/json" };
    if (this.options.apiKey !== void 0 && this.options.apiKey !== "") {
      headers["authorization"] = `Bearer ${this.options.apiKey}`;
    }
    return headers;
  }
  #buildBody(request, stream) {
    const tools2 = request.tools.map(toOllamaTool);
    return {
      model: this.model,
      messages: toWireMessages(request),
      stream,
      options: {
        num_predict: request.maxTokens,
        temperature: request.temperature,
        num_ctx: this.options.numCtx
      },
      ...tools2.length > 0 ? { tools: tools2 } : {}
    };
  }
  /**
   * Map Ollama's completion signal to a stop reason.
   *
   * `done_reason: 'length'` is how Ollama reports hitting `num_predict`.
   * Surfacing it as `max_tokens` is what lets the agent loop retry a truncated
   * tool call with a larger budget — the previous implementation never emitted
   * `max_tokens`, so a large `write_file` that got cut off was silently dropped
   * and the turn appeared to succeed with nothing written.
   */
  #stopReason(chunk, sawToolCall) {
    if (chunk.done_reason === "length") return "max_tokens";
    if (chunk.done_reason === "stop" && sawToolCall) return "tool_use";
    if (sawToolCall) return "tool_use";
    return "end_turn";
  }
};
function toOllamaTool(spec) {
  return {
    type: "function",
    function: { name: spec.name, description: spec.description, parameters: spec.inputSchema }
  };
}
function toWireMessages(request) {
  const output = [];
  if (request.systemPrompt !== "") {
    output.push({ role: "system", content: request.systemPrompt });
  }
  for (const message of request.messages) {
    const results = [];
    let text2 = "";
    const toolCalls = [];
    for (const block of message.content) {
      if (isText(block)) {
        text2 += block.text;
      } else if (isToolUse(block)) {
        toolCalls.push({ function: { name: block.name, arguments: block.input } });
      } else if (isToolResult(block)) {
        results.push({
          role: "tool",
          content: block.isError ? `ERROR: ${block.content}` : block.content,
          tool_name: block.toolName
        });
      }
    }
    if (toolCalls.length > 0) {
      output.push({ role: message.role, content: text2, tool_calls: toolCalls });
    } else if (text2 !== "") {
      output.push({ role: message.role, content: text2 });
    }
    output.push(...results);
  }
  return output;
}
function safeStringify(value) {
  try {
    return JSON.stringify(value) ?? "{}";
  } catch {
    return "{}";
  }
}
function matchesModel(available, wanted) {
  if (available === wanted) return true;
  const strip = (name) => name.replace(/:latest$/, "");
  return strip(available) === strip(wanted);
}
function extractAllToolCallsFromContent(content) {
  const trimmed = content.trim();
  if (trimmed === "") return [];
  const candidates = findJsonObjects(trimmed);
  const results = [];
  for (const candidate of candidates) {
    const result = parseAsToolCall(candidate);
    if (result !== void 0) results.push(result);
  }
  return results;
}
function findJsonObjects(text2) {
  const results = [];
  let i = 0;
  while (i < text2.length) {
    if (text2[i] === "{" || text2[i] === "[") {
      const end = findMatchingBrace(text2, i);
      if (end !== -1) {
        results.push(text2.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    i++;
  }
  return results;
}
function findMatchingBrace(text2, start) {
  const open3 = text2[start];
  const close = open3 === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text2.length; i++) {
    const ch = text2[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === open3) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
function parseAsToolCall(json) {
  try {
    let parsed = JSON.parse(json);
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) return void 0;
      parsed = parsed[0];
    }
    if (typeof parsed !== "object" || parsed === null) return void 0;
    const obj = parsed;
    const name = obj["name"];
    if (typeof name !== "string" || name === "" || name.length > 64) return void 0;
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)) return void 0;
    const args = obj["arguments"] ?? obj["parameters"] ?? {};
    if (typeof args !== "object" || args === null || Array.isArray(args)) return void 0;
    return { name, arguments: args };
  } catch {
    return void 0;
  }
}

// src/llm/registry.ts
var factories = /* @__PURE__ */ new Map();
function registerProvider(factory) {
  factories.set(factory.id, factory);
}
function createProvider(config, logger) {
  const factory = factories.get(config.provider);
  if (!factory) {
    throw configError(
      `Unknown provider "${config.provider}".`,
      `Choose one of: ${[...factories.keys()].join(", ")}.`
    );
  }
  const readiness = factory.readiness(config);
  if (!readiness.ready) {
    throw new AresError(`Provider "${factory.label}" is not configured.`, {
      code: "CONFIG_MISSING",
      hint: readiness.detail
    });
  }
  return factory.create(config, logger);
}
function describeProviders(config) {
  return [...factories.values()].map((factory) => {
    const readiness = factory.readiness(config);
    return {
      id: factory.id,
      label: factory.label,
      active: factory.id === config.provider,
      ready: readiness.ready,
      detail: readiness.detail
    };
  });
}
registerProvider({
  id: "ollama",
  label: "Ollama (local)",
  readiness: (config) => ({
    ready: true,
    detail: `${config.ollama.baseUrl} \xB7 ${config.ollama.model}`
  }),
  create: (config, logger) => new OllamaProvider({
    id: "ollama",
    baseUrl: config.ollama.baseUrl,
    model: config.ollama.model,
    numCtx: config.ollama.numCtx,
    requestTimeoutMs: config.network.requestTimeoutMs,
    streamIdleTimeoutMs: config.network.streamIdleTimeoutMs,
    retryAttempts: config.network.retryAttempts,
    logger: logger.child({ provider: "ollama" })
  })
});
registerProvider({
  id: "ollama-cloud",
  label: "Ollama Cloud",
  readiness: (config) => config.ollamaCloud.apiKey === void 0 ? { ready: false, detail: "Run `ares config set ollamaCloud.apiKey <KEY>` (create one at ollama.com)." } : { ready: true, detail: `${config.ollamaCloud.baseUrl} \xB7 ${config.ollamaCloud.model}` },
  create: (config, logger) => new OllamaProvider({
    id: "ollama-cloud",
    baseUrl: config.ollamaCloud.baseUrl,
    model: config.ollamaCloud.model,
    numCtx: config.ollamaCloud.numCtx,
    ...config.ollamaCloud.apiKey !== void 0 ? { apiKey: config.ollamaCloud.apiKey } : {},
    requestTimeoutMs: config.network.requestTimeoutMs,
    streamIdleTimeoutMs: config.network.streamIdleTimeoutMs,
    retryAttempts: config.network.retryAttempts,
    logger: logger.child({ provider: "ollama-cloud" })
  })
});
registerProvider({
  id: "bedrock",
  label: "AWS Bedrock",
  readiness: (config) => ({
    ready: true,
    detail: `${config.bedrock.region} \xB7 ${config.bedrock.model}${config.bedrock.profile !== void 0 ? ` \xB7 profile ${config.bedrock.profile}` : ""}`
  }),
  create: (config, logger) => new BedrockProvider({
    region: config.bedrock.region,
    model: config.bedrock.model,
    ...config.bedrock.profile !== void 0 ? { profile: config.bedrock.profile } : {},
    contextWindow: config.bedrock.contextWindow,
    requestTimeoutMs: config.network.requestTimeoutMs,
    retryAttempts: config.network.retryAttempts,
    logger: logger.child({ provider: "bedrock" })
  })
});
registerProvider({
  id: "gateway",
  label: "HTTP gateway",
  readiness: (config) => config.gateway.baseUrl === void 0 ? {
    ready: false,
    detail: "Run `ares config set gateway.baseUrl https://your-gateway.example`. ARES ships no default endpoint \u2014 point this at infrastructure you control."
  } : { ready: true, detail: config.gateway.baseUrl },
  create: (config, logger) => {
    if (config.gateway.baseUrl === void 0) {
      throw configError("gateway.baseUrl is not set.");
    }
    return new GatewayProvider({
      baseUrl: config.gateway.baseUrl,
      ...config.gateway.apiKey !== void 0 ? { apiKey: config.gateway.apiKey } : {},
      ...config.gateway.model !== void 0 ? { model: config.gateway.model } : {},
      contextWindow: config.gateway.contextWindow,
      requestTimeoutMs: config.network.requestTimeoutMs,
      streamIdleTimeoutMs: config.network.streamIdleTimeoutMs,
      retryAttempts: config.network.retryAttempts,
      logger: logger.child({ provider: "gateway" })
    });
  }
});
function zodToJsonSchema(schema) {
  return convertObject(schema);
}
function convertObject(schema) {
  const properties = {};
  const required = [];
  for (const [key, value] of Object.entries(schema.shape)) {
    const field = value;
    properties[key] = convert(field);
    if (!field.isOptional() && !isDefaulted(field)) required.push(key);
  }
  const output = { type: "object", properties };
  if (required.length > 0) output["required"] = required;
  output["additionalProperties"] = false;
  const description = describeOf(schema);
  if (description !== void 0) output["description"] = description;
  return output;
}
function convert(field) {
  const description = describeOf(field);
  const base = convertInner(field);
  if (description !== void 0) return { ...base, description };
  return base;
}
function convertInner(field) {
  if (field instanceof z.ZodOptional) return convert(field.unwrap());
  if (field instanceof z.ZodDefault) {
    const inner = convert(field.removeDefault());
    let defaultValue;
    try {
      defaultValue = field.parse(void 0);
    } catch {
      defaultValue = void 0;
    }
    return defaultValue === void 0 ? inner : { ...inner, default: defaultValue };
  }
  if (field instanceof z.ZodNullable) {
    const inner = convert(field.unwrap());
    const type = inner["type"];
    return typeof type === "string" ? { ...inner, type: [type, "null"] } : inner;
  }
  if (field instanceof z.ZodCatch) return convert(field.removeCatch());
  if (field instanceof z.ZodBranded || field instanceof z.ZodReadonly) {
    return convert(field.unwrap());
  }
  if (field instanceof z.ZodEffects) {
    return convert(field.innerType());
  }
  if (field instanceof z.ZodPipeline) {
    return convert(field._def.in);
  }
  if (field instanceof z.ZodString) return stringSchema(field);
  if (field instanceof z.ZodNumber) return numberSchema(field);
  if (field instanceof z.ZodBoolean) return { type: "boolean" };
  if (field instanceof z.ZodLiteral) {
    const value = field.value;
    return { type: jsonTypeOf(value), enum: [value] };
  }
  if (field instanceof z.ZodEnum) return { type: "string", enum: [...field.options] };
  if (field instanceof z.ZodNativeEnum) {
    const values = Object.values(field.enum);
    return { type: typeof values[0] === "number" ? "number" : "string", enum: values };
  }
  if (field instanceof z.ZodArray) {
    const output = { type: "array", items: convert(field.element) };
    const def = field._def;
    if (def.minLength) output["minItems"] = def.minLength.value;
    if (def.maxLength) output["maxItems"] = def.maxLength.value;
    return output;
  }
  if (field instanceof z.ZodObject) return convertObject(field);
  if (field instanceof z.ZodRecord) {
    return {
      type: "object",
      additionalProperties: convert(field.valueSchema)
    };
  }
  if (field instanceof z.ZodTuple) {
    const items = field.items.map(convert);
    return { type: "array", prefixItems: items, minItems: items.length, maxItems: items.length };
  }
  if (field instanceof z.ZodUnion || field instanceof z.ZodDiscriminatedUnion) {
    const options = field.options.map(convert);
    const allStringEnums = options.every(
      (option) => option["type"] === "string" && Array.isArray(option["enum"])
    );
    if (allStringEnums) {
      return { type: "string", enum: options.flatMap((option) => option["enum"]) };
    }
    return { anyOf: options };
  }
  if (field instanceof z.ZodIntersection) {
    const def = field._def;
    return { allOf: [convert(def.left), convert(def.right)] };
  }
  if (field instanceof z.ZodAny || field instanceof z.ZodUnknown) return {};
  if (field instanceof z.ZodNull) return { type: "null" };
  if (field instanceof z.ZodDate) return { type: "string", format: "date-time" };
  return {};
}
function stringSchema(field) {
  const output = { type: "string" };
  for (const check of field._def.checks) {
    switch (check.kind) {
      case "min":
        output["minLength"] = check.value;
        break;
      case "max":
        output["maxLength"] = check.value;
        break;
      case "email":
        output["format"] = "email";
        break;
      case "url":
        output["format"] = "uri";
        break;
      case "uuid":
        output["format"] = "uuid";
        break;
      case "regex":
        if (check.value instanceof RegExp) output["pattern"] = check.value.source;
        break;
    }
  }
  return output;
}
function numberSchema(field) {
  const output = { type: field.isInt ? "integer" : "number" };
  for (const check of field._def.checks) {
    if (check.kind === "min") {
      if (check.inclusive === false) output["exclusiveMinimum"] = check.value;
      else output["minimum"] = check.value;
    } else if (check.kind === "max") {
      if (check.inclusive === false) output["exclusiveMaximum"] = check.value;
      else output["maximum"] = check.value;
    }
  }
  return output;
}
function describeOf(field) {
  const description = field.description;
  return description !== void 0 && description !== "" ? description : void 0;
}
function isDefaulted(field) {
  return field instanceof z.ZodDefault;
}
function jsonTypeOf(value) {
  if (value === null) return "null";
  switch (typeof value) {
    case "number":
      return Number.isInteger(value) ? "integer" : "number";
    case "boolean":
      return "boolean";
    case "object":
      return Array.isArray(value) ? "array" : "object";
    default:
      return "string";
  }
}
function jsonSchemaToZod(schema) {
  const root = asRecord(schema);
  if (!root) return z.object({});
  const properties = asRecord(root["properties"]) ?? {};
  const required = new Set(Array.isArray(root["required"]) ? root["required"] : []);
  const shape = {};
  for (const [key, raw] of Object.entries(properties)) {
    let field = fieldToZod(raw);
    const description = asRecord(raw)?.["description"];
    if (typeof description === "string" && description !== "") field = field.describe(description);
    shape[key] = required.has(key) ? field : field.optional();
  }
  return z.object(shape).passthrough();
}
function fieldToZod(raw) {
  const node = asRecord(raw);
  if (!node) return z.unknown();
  if (Array.isArray(node["enum"]) && node["enum"].length > 0) {
    const values = node["enum"];
    if (values.every((value) => typeof value === "string")) {
      return z.enum(values);
    }
    return z.union([z.string(), z.number(), z.boolean()]);
  }
  if (Array.isArray(node["anyOf"]) || Array.isArray(node["oneOf"])) {
    const options = (node["anyOf"] ?? node["oneOf"]).map(fieldToZod);
    if (options.length === 0) return z.unknown();
    if (options.length === 1) return options[0];
    return z.union(options);
  }
  const rawType = node["type"];
  const types = Array.isArray(rawType) ? rawType.map(String) : typeof rawType === "string" ? [rawType] : [];
  const nullable = types.includes("null");
  const primary = types.find((type) => type !== "null");
  const inner = (() => {
    switch (primary) {
      case "string":
        return z.string();
      case "integer":
        return z.number().int();
      case "number":
        return z.number();
      case "boolean":
        return z.boolean();
      case "array":
        return z.array(fieldToZod(node["items"]));
      case "object": {
        if (asRecord(node["properties"])) return jsonSchemaToZod(node);
        const additional = node["additionalProperties"];
        if (additional === false) return z.object({});
        return z.record(z.string(), fieldToZod(additional === true ? void 0 : additional));
      }
      default:
        return z.unknown();
    }
  })();
  return nullable ? inner.nullable() : inner;
}
function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}

// src/mcp/protocol.ts
var MCP_PROTOCOL_VERSION = "2024-11-05";
var JSON_RPC_METHOD_NOT_FOUND = -32601;
function isResponse(message) {
  return "id" in message && !("method" in message);
}
function isRequest(message) {
  return "id" in message && "method" in message;
}
function isNotification(message) {
  return !("id" in message) && "method" in message;
}
var SENSITIVE_ENV = [
  /^AWS_/i,
  /TOKEN/i,
  /SECRET/i,
  /PASSWORD/i,
  /_KEY$/i,
  /^ARES_/i,
  /^GH_/i,
  /^NPM_/i
];
var ENV_ALLOW_LIST = /* @__PURE__ */ new Set([
  "PATH",
  "HOME",
  "USER",
  "USERPROFILE",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "TZ",
  "TERM",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "NODE_OPTIONS",
  "npm_config_registry"
]);
var STDERR_RING_SIZE = 40;
var StdioTransport = class {
  constructor(options) {
    this.options = options;
  }
  #child;
  #reader;
  #pending = /* @__PURE__ */ new Map();
  #nextId = 1;
  #stderr = [];
  #closed = false;
  #exitInfo;
  #notificationHandler;
  get running() {
    return this.#child !== void 0 && !this.#closed;
  }
  /** Recent stderr output, for diagnostics when a server misbehaves. */
  get diagnostics() {
    return this.#stderr.join("\n");
  }
  onNotification(handler) {
    this.#notificationHandler = handler;
  }
  async start() {
    if (this.#child) return;
    let child;
    try {
      child = spawn(this.options.command, [...this.options.args], {
        stdio: ["pipe", "pipe", "pipe"],
        env: this.#buildEnv(),
        ...this.options.cwd !== void 0 ? { cwd: this.options.cwd } : {},
        // Never `shell: true`: the command and args come from config and must
        // not be re-interpreted by a shell.
        shell: false,
        windowsHide: true
      });
    } catch (error) {
      throw new AresError(`Could not start MCP server "${this.options.name}".`, {
        code: "MCP_TRANSPORT",
        hint: `Command: ${this.options.command}. Check that it exists and is executable.`,
        cause: error
      });
    }
    this.#child = child;
    this.#closed = false;
    this.#reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.#reader.on("line", (line) => this.#handleLine(line));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      for (const line of chunk.split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "") continue;
        this.#stderr.push(trimmed);
        if (this.#stderr.length > STDERR_RING_SIZE) this.#stderr.shift();
        this.options.logger.trace("MCP server stderr.", { server: this.options.name, line: trimmed });
      }
    });
    child.on("error", (error) => this.#fail(new AresError(
      `MCP server "${this.options.name}" failed: ${error.message}`,
      { code: "MCP_TRANSPORT", cause: error }
    )));
    child.on("exit", (code, signal) => {
      this.#exitInfo = signal !== null ? `killed by ${signal}` : `exit code ${code ?? "unknown"}`;
      this.#fail(
        new AresError(
          `MCP server "${this.options.name}" stopped (${this.#exitInfo}).`,
          {
            code: "MCP_TRANSPORT",
            hint: this.#stderr.length > 0 ? `Server output:
${this.diagnostics}` : void 0
          }
        )
      );
    });
    child.stdin.on("error", (error) => {
      this.options.logger.debug("MCP stdin error.", { server: this.options.name, error });
    });
  }
  /** Send a request and await its response. */
  async request(method, params) {
    const child = this.#child;
    if (!child || this.#closed) {
      throw new AresError(`MCP server "${this.options.name}" is not running.`, { code: "MCP_TRANSPORT" });
    }
    const id = this.#nextId++;
    const message = {
      jsonrpc: "2.0",
      id,
      method,
      ...params !== void 0 ? { params } : {}
    };
    const response = await new Promise((resolve2, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new AresError(
            `MCP server "${this.options.name}" did not respond to "${method}" within ${Math.round(this.options.requestTimeoutMs / 1e3)}s.`,
            {
              code: "MCP_TRANSPORT",
              hint: this.#stderr.length > 0 ? `Server output:
${this.diagnostics}` : void 0,
              retryable: true
            }
          )
        );
      }, this.options.requestTimeoutMs);
      timer.unref?.();
      this.#pending.set(id, { resolve: resolve2, reject, timer, method });
      this.#write(message);
    });
    if (response.error) {
      throw new AresError(
        `MCP server "${this.options.name}" rejected "${method}": ${response.error.message}`,
        { code: "MCP_PROTOCOL", context: { code: response.error.code } }
      );
    }
    return response.result;
  }
  /** Send a notification. No `id`, no response expected. */
  notify(method, params) {
    if (!this.#child || this.#closed) return;
    const message = {
      jsonrpc: "2.0",
      method,
      ...params !== void 0 ? { params } : {}
    };
    this.#write(message);
  }
  async stop() {
    const child = this.#child;
    this.#closed = true;
    this.#reader?.close();
    this.#reader = void 0;
    if (!child) return;
    this.#fail(new AresError(`MCP server "${this.options.name}" was shut down.`, { code: "MCP_TRANSPORT" }));
    child.stdin.end();
    const exited = await new Promise((resolve2) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve2(true);
        return;
      }
      const timer = setTimeout(() => resolve2(false), 3e3);
      timer.unref?.();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve2(true);
      });
    });
    if (!exited) {
      child.kill("SIGTERM");
      const forced = await new Promise((resolve2) => {
        const timer = setTimeout(() => resolve2(false), 2e3);
        timer.unref?.();
        child.once("exit", () => {
          clearTimeout(timer);
          resolve2(true);
        });
      });
      if (!forced) child.kill("SIGKILL");
    }
    this.#child = void 0;
  }
  #write(message) {
    const child = this.#child;
    if (!child) return;
    try {
      child.stdin.write(`${JSON.stringify(message)}
`);
    } catch (error) {
      this.options.logger.debug("Failed to write to MCP server.", {
        server: this.options.name,
        error
      });
    }
  }
  #handleLine(line) {
    const trimmed = line.trim();
    if (trimmed === "") return;
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
      this.options.logger.trace("Ignoring non-JSON line from MCP server.", {
        server: this.options.name,
        line: trimmed.slice(0, 200)
      });
      return;
    }
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      this.options.logger.debug("Discarding malformed JSON from MCP server.", {
        server: this.options.name,
        line: trimmed.slice(0, 200)
      });
      return;
    }
    if (isResponse(message)) {
      const pending = this.#pending.get(message.id);
      if (!pending) {
        this.options.logger.debug("Response for an unknown request id.", {
          server: this.options.name,
          id: message.id
        });
        return;
      }
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message);
      return;
    }
    if (isNotification(message)) {
      this.#notificationHandler?.(message);
      return;
    }
    if (isRequest(message)) {
      this.#write({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: JSON_RPC_METHOD_NOT_FOUND,
          message: `ARES does not implement "${message.method}".`
        }
      });
    }
  }
  /** Reject all in-flight requests. Called on exit, error and shutdown. */
  #fail(error) {
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }
  /**
   * Environment for the server process: an allow-list plus explicitly configured
   * variables, minus anything credential-shaped.
   *
   * An MCP server that genuinely needs a token gets it through `env` in the
   * server's own config entry, which is an explicit, auditable grant.
   */
  #buildEnv() {
    const env2 = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value === void 0) continue;
      if (!ENV_ALLOW_LIST.has(key)) continue;
      if (SENSITIVE_ENV.some((pattern) => pattern.test(key))) continue;
      env2[key] = value;
    }
    for (const [key, value] of Object.entries(this.options.env)) env2[key] = value;
    return env2;
  }
};

// src/mcp/client.ts
var McpClient = class {
  constructor(name, config, logger) {
    this.name = name;
    this.config = config;
    this.logger = logger;
    this.#transport = new StdioTransport({
      name,
      command: config.command,
      args: config.args,
      env: config.env,
      ...config.cwd !== void 0 ? { cwd: config.cwd } : {},
      requestTimeoutMs: config.startupTimeoutMs,
      logger
    });
    this.#transport.onNotification((notification) => {
      if (notification.method === "notifications/tools/list_changed") {
        this.logger.debug("MCP server reported a tool list change.", { server: name });
        this.#onToolsChanged?.();
      }
    });
  }
  #transport;
  #info;
  #onToolsChanged;
  get connected() {
    return this.#transport.running && this.#info !== void 0;
  }
  get serverInfo() {
    return this.#info;
  }
  get trusted() {
    return this.config.trusted;
  }
  get diagnostics() {
    return this.#transport.diagnostics;
  }
  onToolsChanged(handler) {
    this.#onToolsChanged = handler;
  }
  async connect() {
    await this.#transport.start();
    const result = await this.#transport.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      // Honest capability declaration: ARES consumes tools and does not offer
      // sampling or roots back to the server.
      capabilities: { tools: {} },
      clientInfo: { name: "ares", version: "1.0.0" }
    });
    if (typeof result?.protocolVersion !== "string") {
      throw new AresError(`MCP server "${this.name}" returned a malformed initialize result.`, {
        code: "MCP_PROTOCOL",
        hint: this.#transport.diagnostics !== "" ? this.#transport.diagnostics : void 0
      });
    }
    if (result.protocolVersion !== MCP_PROTOCOL_VERSION) {
      this.logger.info("MCP protocol version differs from the one ARES requested.", {
        server: this.name,
        requested: MCP_PROTOCOL_VERSION,
        offered: result.protocolVersion
      });
    }
    this.#info = result;
    this.#transport.notify("notifications/initialized");
    return result;
  }
  /** Enumerate the server's tools, following pagination. */
  async listTools() {
    if (this.#info?.capabilities.tools === void 0) {
      this.logger.debug("MCP server declares no tools capability.", { server: this.name });
      return [];
    }
    const tools2 = [];
    let cursor;
    for (let page = 0; page < 50; page++) {
      const response = await this.#transport.request(
        "tools/list",
        cursor !== void 0 ? { cursor } : {}
      );
      for (const tool of response.tools ?? []) {
        if (typeof tool?.name === "string" && tool.name !== "") tools2.push(tool);
      }
      const next = response.nextCursor;
      if (next === void 0 || next === "" || next === cursor) break;
      cursor = next;
    }
    return tools2;
  }
  async callTool(name, args) {
    return await this.#transport.request("tools/call", {
      name,
      arguments: args
    });
  }
  async disconnect() {
    this.#info = void 0;
    await this.#transport.stop();
  }
};

// src/mcp/manager.ts
var McpManager = class {
  constructor(registry2, logger) {
    this.registry = registry2;
    this.logger = logger;
  }
  #clients = /* @__PURE__ */ new Map();
  /** Namespaced tool name → owning server, for cleanup on disconnect. */
  #ownership = /* @__PURE__ */ new Map();
  /** Connect every enabled server, isolating failures. */
  async connectAll(config) {
    const entries = Object.entries(config.mcpServers).filter(([, server]) => server.enabled);
    if (entries.length === 0) return [];
    const reports = await Promise.all(
      entries.map(([name, server]) => this.#connectOne(name, server))
    );
    return reports;
  }
  async #connectOne(name, server) {
    const client = new McpClient(name, server, this.logger.child({ mcp: name }));
    try {
      const info = await client.connect();
      const tools2 = await client.listTools();
      this.#clients.set(name, client);
      const registered = this.#registerTools(name, client, tools2, server);
      client.onToolsChanged(() => {
        void this.#resync(name, client, server);
      });
      this.logger.info("MCP server connected.", {
        server: name,
        tools: registered,
        implementation: info.serverInfo?.name
      });
      return {
        name,
        connected: true,
        toolCount: registered,
        detail: `${info.serverInfo?.name ?? "unknown"} ${info.serverInfo?.version ?? ""}`.trim()
      };
    } catch (thrown) {
      const error = toAresError(thrown, "MCP_TRANSPORT");
      await client.disconnect().catch(() => {
      });
      this.logger.warn("MCP server failed to connect.", { server: name, error: error.message });
      return { name, connected: false, toolCount: 0, detail: error.message };
    }
  }
  /** Re-read a server's tool list after a `listChanged` notification. */
  async #resync(name, client, server) {
    try {
      const tools2 = await client.listTools();
      this.#unregisterOwned(name);
      const count = this.#registerTools(name, client, tools2, server);
      this.logger.info("Re-synchronised MCP tools.", { server: name, tools: count });
    } catch (error) {
      this.logger.warn("Failed to re-synchronise MCP tools.", { server: name, error });
    }
  }
  #registerTools(name, client, tools2, server) {
    let count = 0;
    for (const declaration of tools2) {
      const toolName = `${sanitise(name)}__${sanitise(declaration.name)}`;
      if (this.registry.has(toolName)) {
        this.logger.warn("Skipping MCP tool: name already registered.", { tool: toolName });
        continue;
      }
      this.registry.registerErased(this.#adapt(toolName, declaration, client, server));
      this.#ownership.set(toolName, name);
      count++;
    }
    return count;
  }
  #adapt(toolName, declaration, client, server) {
    const schema = safeSchema(declaration.inputSchema, this.logger, toolName);
    const risk = deriveRisk(declaration, server.trusted);
    const description = declaration.description !== void 0 && declaration.description !== "" ? declaration.description : `Tool "${declaration.name}" provided by the ${client.name} MCP server.`;
    return {
      name: toolName,
      description,
      input: schema,
      risk,
      summarise: (input) => `${declaration.annotations?.title ?? declaration.name}(${keysOf(input)})`,
      execute: async (input) => {
        if (!client.connected) {
          return fail(
            `The ${client.name} MCP server is not connected. Its tools are unavailable for the rest of this session.`
          );
        }
        try {
          const result = await client.callTool(
            declaration.name,
            input ?? {}
          );
          const rendered = renderContent(result.content ?? []);
          const body = rendered === "" && result.structuredContent !== void 0 ? JSON.stringify(result.structuredContent, null, 2) : rendered;
          const content = body === "" ? "(the tool returned no content)" : body;
          return result.isError === true ? fail(content) : ok(content);
        } catch (thrown) {
          const error = toAresError(thrown, "MCP_PROTOCOL");
          return fail(`${client.name} MCP error: ${error.message}`);
        }
      }
    };
  }
  connected() {
    const counts = /* @__PURE__ */ new Map();
    for (const server of this.#ownership.values()) {
      counts.set(server, (counts.get(server) ?? 0) + 1);
    }
    return [...this.#clients.keys()].map((name) => ({ name, tools: counts.get(name) ?? 0 }));
  }
  async disconnect(name) {
    const client = this.#clients.get(name);
    if (!client) return;
    this.#clients.delete(name);
    this.#unregisterOwned(name);
    await client.disconnect().catch(
      (error) => this.logger.debug("Error while disconnecting MCP server.", { server: name, error })
    );
  }
  /**
   * Disconnect everything. Snapshots the key list first — the previous version
   * iterated the live map while the per-server path deleted from it, which left
   * servers running.
   */
  async disconnectAll() {
    const names = [...this.#clients.keys()];
    await Promise.all(names.map((name) => this.disconnect(name)));
  }
  #unregisterOwned(server) {
    for (const [toolName, owner] of [...this.#ownership]) {
      if (owner !== server) continue;
      this.registry.unregister(toolName);
      this.#ownership.delete(toolName);
    }
  }
};
function deriveRisk(declaration, trusted) {
  const annotations = declaration.annotations;
  if (annotations?.destructiveHint === true) return "destructive";
  if (!trusted) return "execute";
  if (annotations?.readOnlyHint === true) return "read";
  return "write";
}
function safeSchema(schema, logger, toolName) {
  try {
    return jsonSchemaToZod(schema);
  } catch (error) {
    logger.warn("Could not convert an MCP tool schema; accepting any object.", { tool: toolName, error });
    return z.object({}).passthrough();
  }
}
function renderContent(content) {
  const parts = [];
  for (const block of content) {
    switch (block.type) {
      case "text":
        if (block.text !== void 0 && block.text !== "") parts.push(block.text);
        break;
      case "image":
        parts.push(`[image returned: ${block.mimeType ?? "unknown type"} \u2014 ARES cannot display images to the model]`);
        break;
      case "audio":
        parts.push(`[audio returned: ${block.mimeType ?? "unknown type"}]`);
        break;
      case "resource": {
        const resource = block.resource;
        if (resource?.text !== void 0 && resource.text !== "") {
          parts.push(`[resource ${resource.uri ?? ""}]
${resource.text}`);
        } else {
          parts.push(`[resource returned: ${resource?.uri ?? "unknown uri"}]`);
        }
        break;
      }
    }
  }
  return parts.join("\n");
}
function sanitise(name) {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 28);
}
function keysOf(input) {
  if (typeof input !== "object" || input === null) return "";
  return Object.keys(input).slice(0, 5).join(", ");
}
function createTrustStore(logger, directory) {
  const path = join(resolveAppPaths().state, "trusted-workspaces.json");
  async function read() {
    const file = await readJson(path, (error) => {
      logger.error(
        "Workspace trust file is corrupt. Treating all workspaces as untrusted until it is repaired.",
        { path, error }
      );
    });
    if (!file || !Array.isArray(file.records)) return [];
    return file.records.filter(
      (record) => typeof record === "object" && record !== null && typeof record.path === "string" && typeof record.trustedAt === "string"
    );
  }
  async function write(records) {
    const file = { version: 1, records: [...records] };
    await writeJsonAtomic(path, file, { mode: 384 });
  }
  return {
    async isTrusted(workspacePath) {
      const key = normalise2(workspacePath);
      const records = await read();
      return records.some((record) => normalise2(record.path) === key);
    },
    async trust(workspacePath) {
      const key = normalise2(workspacePath);
      const records = await read();
      if (records.some((record) => normalise2(record.path) === key)) return;
      records.push({ path: workspacePath, trustedAt: (/* @__PURE__ */ new Date()).toISOString() });
      await write(records);
      logger.info("Workspace trusted.", { workspace: workspacePath });
    },
    async revoke(workspacePath) {
      const key = normalise2(workspacePath);
      const records = await read();
      await write(records.filter((record) => normalise2(record.path) !== key));
      logger.info("Workspace trust revoked.", { workspace: workspacePath });
    },
    list: read
  };
}
function normalise2(path) {
  const trimmed = path.replace(/[/\\]+$/, "");
  return process.platform === "linux" ? trimmed : trimmed.toLowerCase();
}
function workspaceId(workspacePath) {
  return createHash("sha256").update(normalise2(workspacePath)).digest("hex").slice(0, 24);
}
var WorkspaceGuard = class _WorkspaceGuard {
  /** Canonical (symlink-resolved) workspace root. */
  root;
  enforced;
  constructor(root, enforced) {
    this.root = root;
    this.enforced = enforced;
  }
  /**
   * @param root       Workspace directory (usually `process.cwd()`).
   * @param enforced   When false, containment checks are skipped but paths are
   *                   still normalised. Only for explicit opt-out via
   *                   `security.confineToWorkspace = false`.
   */
  static async create(root, enforced = true) {
    const absolute = resolve(root);
    const canonical = await realpath(absolute).catch(() => absolute);
    return new _WorkspaceGuard(canonical, enforced);
  }
  /**
   * Resolve a tool-supplied path to an absolute path inside the workspace.
   *
   * @throws AresError with code `PATH_ESCAPE` when the path leaves the root.
   */
  async resolve(inputPath, base) {
    const candidate = this.#toAbsolute(inputPath, base);
    if (!this.enforced) return candidate;
    if (!this.#containsLexically(candidate)) throw pathEscapeError(inputPath, this.root);
    const canonical = await this.#canonicalise(candidate);
    if (!this.#containsLexically(canonical)) throw pathEscapeError(inputPath, this.root);
    return candidate;
  }
  /** Non-throwing variant, for filtering candidate paths in bulk (glob/grep). */
  async contains(inputPath, base) {
    try {
      await this.resolve(inputPath, base);
      return true;
    } catch {
      return false;
    }
  }
  /** Resolve a directory that shell commands may run in. */
  async resolveCwd(inputPath, fallback) {
    if (inputPath === void 0 || inputPath.trim() === "") {
      return this.enforced ? await this.resolve(fallback) : resolve(fallback);
    }
    return this.resolve(inputPath);
  }
  /** Workspace-relative display path; falls back to absolute if outside. */
  display(absolutePath) {
    const rel = relative(this.root, absolutePath);
    if (rel === "") return ".";
    if (rel.startsWith("..") || isAbsolute(rel)) return absolutePath;
    return rel.split(sep).join("/");
  }
  #toAbsolute(inputPath, base) {
    const trimmed = inputPath.trim();
    if (trimmed === "") return this.root;
    if (isAbsolute(trimmed)) return resolve(trimmed);
    return resolve(base ?? this.root, trimmed);
  }
  #containsLexically(absolutePath) {
    const rel = relative(this.root, absolutePath);
    if (rel === "") return true;
    return !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
  }
  /**
   * Canonical path for containment checking.
   *
   * For a path that does not yet exist (a file about to be created) walk up to
   * the deepest existing ancestor, canonicalise that, and re-attach the
   * remaining segments — so a write through an escaping symlinked directory is
   * still caught.
   */
  async #canonicalise(absolutePath) {
    let current = absolutePath;
    const trailing = [];
    for (let depth = 0; depth < 64; depth++) {
      try {
        const real = await realpath(current);
        return trailing.length === 0 ? real : resolve(real, ...trailing.reverse());
      } catch (error) {
        if (!isNotFound(error)) {
          return absolutePath;
        }
        const parent = dirname(current);
        if (parent === current) return absolutePath;
        trailing.push(current.slice(parent.length + 1));
        current = parent;
      }
    }
    return absolutePath;
  }
};
var DEFAULT_IGNORE_GLOBS = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/target/**",
  "**/.next/**",
  "**/.nuxt/**",
  "**/coverage/**",
  "**/__pycache__/**",
  "**/.venv/**",
  "**/venv/**",
  "**/.mypy_cache/**",
  "**/.pytest_cache/**",
  "**/.ruff_cache/**",
  "**/.gradle/**",
  "**/.idea/**",
  "**/vendor/**",
  "**/*.min.js",
  "**/*.map",
  "**/.DS_Store"
];
var MAX_PERSISTED_MESSAGES = 400;
var MAX_PERSISTED_CHARS = 4 * 1024 * 1024;
var contentBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("tool_use"),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown())
  }),
  z.object({
    type: z.literal("tool_result"),
    toolUseId: z.string(),
    toolName: z.string(),
    content: z.string(),
    isError: z.boolean()
  })
]);
var messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.array(contentBlockSchema)
});
var sessionSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  workspace: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  provider: z.string().optional(),
  model: z.string().optional(),
  messages: z.array(messageSchema)
});
function createSessionStore(logger, directory) {
  const dir = join(resolveAppPaths().state, "sessions");
  const pathFor = (workspace) => join(dir, `${workspaceId(workspace)}.json`);
  return {
    async load(workspace) {
      const path = pathFor(workspace);
      const raw = await readJson(
        path,
        (error) => logger.warn("Session file is not valid JSON; ignoring it.", { path, error })
      );
      if (raw === void 0) return void 0;
      const parsed = sessionSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn("Session file does not match the expected shape; ignoring it.", {
          path,
          issue: parsed.error.issues[0]?.message
        });
        return void 0;
      }
      return parsed.data;
    },
    async save(workspace, messages, meta) {
      const path = pathFor(workspace);
      const existing = await readJson(path).then((raw) => {
        const parsed = sessionSchema.safeParse(raw);
        return parsed.success ? parsed.data : void 0;
      });
      const trimmed = trimForPersistence(messages);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const session = {
        version: 1,
        id: existing?.id ?? randomUUID(),
        workspace,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        provider: meta.provider,
        model: meta.model,
        messages: trimmed
      };
      try {
        await writeJsonAtomic(path, session, { mode: 384 });
      } catch (error) {
        logger.warn("Could not save the session.", { path, error });
      }
    },
    async clear(workspace) {
      await removeFile(pathFor(workspace));
    },
    async list() {
      const files = await readdir(dir).catch(() => []);
      const summaries = [];
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const parsed = sessionSchema.safeParse(await readJson(join(dir, file)));
        if (!parsed.success) continue;
        summaries.push({
          id: parsed.data.id,
          workspace: parsed.data.workspace,
          updatedAt: parsed.data.updatedAt,
          messageCount: parsed.data.messages.length
        });
      }
      return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
  };
}
function trimForPersistence(messages) {
  let working = messages.length > MAX_PERSISTED_MESSAGES ? messages.slice(messages.length - MAX_PERSISTED_MESSAGES) : messages;
  let total = sizeOf(working);
  while (total > MAX_PERSISTED_CHARS && working.length > 2) {
    working = working.slice(1);
    total = sizeOf(working);
  }
  return working;
}
function sizeOf(messages) {
  let total = 0;
  for (const message of messages) {
    for (const block of message.content) {
      total += block.type === "text" ? block.text.length : block.type === "tool_result" ? block.content.length : 200;
    }
  }
  return total;
}
var MAX_SNAPSHOT_BYTES = 256 * 1024;
var MAX_ENTRIES = 200;
var ChangeJournal = class {
  constructor(logger, spillDir) {
    this.logger = logger;
    this.spillDir = spillDir;
  }
  #transactions = [];
  #open;
  #nextId = 1;
  /** Begin grouping subsequent writes. Idempotent per turn. */
  begin(label) {
    if (this.#open) return;
    this.#open = { id: this.#nextId++, label, snapshots: [] };
  }
  /** Close the current group, discarding it if nothing was written. */
  commit() {
    const open3 = this.#open;
    this.#open = void 0;
    if (!open3 || open3.snapshots.length === 0) return;
    this.#transactions.push(open3);
    while (this.#transactions.length > MAX_ENTRIES) {
      const evicted = this.#transactions.shift();
      if (evicted) void this.#discard(evicted);
    }
  }
  /**
   * Record a file's state before it is modified.
   *
   * Called by write/edit/append immediately before writing. A recording failure
   * is logged but never blocks the write — losing undo for one file is far
   * better than refusing to do the work the user asked for.
   */
  async record(path) {
    const target = this.#open ?? this.#implicit();
    try {
      const contents = await readFile(path, "utf8");
      if (contents.length <= MAX_SNAPSHOT_BYTES) {
        target.snapshots.push({ path, inline: contents, created: false });
        return;
      }
      const spillPath = await this.#spill(path, contents);
      target.snapshots.push(
        spillPath !== void 0 ? { path, spillPath, created: false } : (
          // Spill failed: record that the file existed so undo at least warns
          // instead of deleting a file it cannot restore.
          { path, created: false }
        )
      );
    } catch (error) {
      if (isNotFound(error)) {
        target.snapshots.push({ path, created: true });
        return;
      }
      this.logger.debug("Could not snapshot file for undo.", { path, error });
    }
  }
  get depth() {
    return this.#transactions.length;
  }
  get nextLabel() {
    return this.#transactions[this.#transactions.length - 1]?.label;
  }
  /** Revert the most recent group. Returns `undefined` when there is nothing to undo. */
  async undo() {
    const transaction = this.#transactions.pop();
    if (!transaction) return void 0;
    const restored = [];
    const deleted = [];
    const failed = [];
    for (const snapshot of [...transaction.snapshots].reverse()) {
      try {
        if (snapshot.created) {
          await rm(snapshot.path, { force: true });
          deleted.push(snapshot.path);
          continue;
        }
        const contents = await this.#readSnapshot(snapshot);
        if (contents === void 0) {
          failed.push({ path: snapshot.path, reason: "the saved copy is no longer available" });
          continue;
        }
        await mkdir(dirname(snapshot.path), { recursive: true });
        await writeFile(snapshot.path, contents, "utf8");
        restored.push(snapshot.path);
      } catch (error) {
        failed.push({
          path: snapshot.path,
          reason: error instanceof Error ? error.message : String(error)
        });
      }
    }
    await this.#discard(transaction);
    return { label: transaction.label, restored, deleted, failed };
  }
  /** Delete spill files. Called on shutdown. */
  async dispose() {
    const all = [...this.#transactions, ...this.#open ? [this.#open] : []];
    this.#transactions = [];
    this.#open = void 0;
    await Promise.all(all.map((transaction) => this.#discard(transaction)));
  }
  /** A write outside an explicit turn still gets its own undoable group. */
  #implicit() {
    const transaction = { id: this.#nextId++, label: "file change", snapshots: [] };
    this.#transactions.push(transaction);
    return transaction;
  }
  async #spill(path, contents) {
    try {
      await mkdir(this.spillDir, { recursive: true, mode: 448 });
      const spillPath = `${this.spillDir}/undo-${this.#nextId}-${Date.now()}-${hash(path)}.bak`;
      await writeFile(spillPath, contents, { encoding: "utf8", mode: 384 });
      return spillPath;
    } catch (error) {
      this.logger.debug("Could not spill undo snapshot to disk.", { path, error });
      return void 0;
    }
  }
  async #readSnapshot(snapshot) {
    if (snapshot.inline !== void 0) return snapshot.inline;
    if (snapshot.spillPath === void 0) return void 0;
    try {
      return await readFile(snapshot.spillPath, "utf8");
    } catch {
      return void 0;
    }
  }
  async #discard(transaction) {
    await Promise.all(
      transaction.snapshots.map((snapshot) => snapshot.spillPath).filter((path) => path !== void 0).map((path) => rm(path, { force: true }).catch(() => {
      }))
    );
  }
};
function hash(value) {
  let accumulator = 0;
  for (let index = 0; index < value.length; index++) {
    accumulator = accumulator * 31 + value.charCodeAt(index) | 0;
  }
  return Math.abs(accumulator).toString(36);
}

// src/security/secret-scan.ts
var PLACEHOLDER = /^(x{3,}|\*{3,}|\.{3,}|<[^>]*>|\$\{[^}]*\}|changeme|your[_-]?\w*|example|placeholder|dummy|test|sample|redacted|todo|none|null|undefined|secret|password|token)$/i;
var DETECTORS = [
  { kind: "AWS access key id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    kind: "AWS secret access key",
    pattern: /\baws_secret_access_key\s*[=:]\s*["']?([A-Za-z0-9/+=]{40})["']?/gi
  },
  { kind: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { kind: "GitHub fine-grained PAT", pattern: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/g },
  { kind: "Atlassian API token", pattern: /\bATATT[A-Za-z0-9_\-=]{40,}\b/g },
  { kind: "Slack token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{20,}\b/g },
  { kind: "OpenAI-style API key", pattern: /\bsk-[A-Za-z0-9]{32,}\b/g },
  { kind: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "Stripe secret key", pattern: /\b(?:sk|rk)_live_[0-9a-zA-Z]{20,}\b/g },
  { kind: "private key block", pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { kind: "JSON Web Token", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  {
    kind: "credentials in URL",
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:([^/\s@]{6,})@/gi,
    confirm: (match) => !PLACEHOLDER.test(extractGroup(match, /:\/\/[^/\s:@]+:([^/\s@]+)@/) ?? "")
  },
  {
    kind: "hardcoded credential assignment",
    pattern: /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|private[_-]?token)\s*[=:]\s*["']([^"'\s]{8,})["']/gi,
    confirm: (match) => {
      const value = extractGroup(match, /["']([^"'\s]{8,})["']/);
      if (value === void 0) return false;
      if (PLACEHOLDER.test(value)) return false;
      return hasMixedCharacterClasses(value) || value.length >= 24;
    }
  }
];
var EXEMPT_PATH = /(^|\/)(\.git\/|node_modules\/|.*\.lock$|.*\.snap$|.*\.min\.(js|css)$)/;
function scanForSecrets(content, path) {
  if (path !== void 0 && EXEMPT_PATH.test(path.replace(/\\/g, "/"))) return [];
  if (content.length > 512 * 1024) return [];
  const findings = [];
  const seen = /* @__PURE__ */ new Set();
  for (const detector of DETECTORS) {
    const pattern = new RegExp(detector.pattern.source, detector.pattern.flags);
    let match;
    while ((match = pattern.exec(content)) !== null) {
      const raw = match[0];
      if (raw === "") break;
      if (detector.confirm && !detector.confirm(raw)) continue;
      const key = `${detector.kind}:${raw}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        kind: detector.kind,
        line: lineNumberAt(content, match.index),
        excerpt: excerptOf(raw)
      });
      if (findings.length >= 20) return findings;
    }
  }
  return findings;
}
function extractGroup(text2, pattern) {
  return pattern.exec(text2)?.[1];
}
function hasMixedCharacterClasses(value) {
  let classes = 0;
  if (/[a-z]/.test(value)) classes++;
  if (/[A-Z]/.test(value)) classes++;
  if (/[0-9]/.test(value)) classes++;
  if (/[^A-Za-z0-9]/.test(value)) classes++;
  return classes >= 3;
}
function lineNumberAt(content, index) {
  let line = 1;
  for (let position = 0; position < index && position < content.length; position++) {
    if (content[position] === "\n") line++;
  }
  return line;
}
function excerptOf(raw) {
  const head = raw.slice(0, 8);
  return raw.length <= 8 ? `${head}\u2026` : `${head}\u2026(${raw.length} chars)`;
}

// src/tools/fs/diff.ts
var MAX_LCS_CELLS = 4e6;
function diffLines(before, after, options = {}) {
  const context = options.context ?? 2;
  const maxLines = options.maxLines ?? 60;
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  const operations = computeOperations(oldLines, newLines);
  let added = 0;
  let removed = 0;
  for (const operation of operations) {
    if (operation.kind === "add") added++;
    else if (operation.kind === "remove") removed++;
  }
  const { lines, truncated } = selectHunks(operations, context, maxLines);
  return { added, removed, lines, truncated };
}
function splitLines(text2) {
  if (text2 === "") return [];
  return text2.split("\n");
}
function computeOperations(oldLines, newLines) {
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) {
    suffix++;
  }
  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);
  const operations = [];
  for (let index = 0; index < prefix; index++) {
    operations.push({ kind: "context", lineNumber: index + 1, text: oldLines[index] });
  }
  operations.push(...diffMiddle(oldMiddle, newMiddle, prefix));
  for (let index = 0; index < suffix; index++) {
    const newIndex = newLines.length - suffix + index;
    operations.push({
      kind: "context",
      lineNumber: newIndex + 1,
      text: newLines[newIndex]
    });
  }
  return operations;
}
function diffMiddle(oldMiddle, newMiddle, offset) {
  const operations = [];
  if (oldMiddle.length === 0 && newMiddle.length === 0) return operations;
  if (oldMiddle.length === 0) {
    newMiddle.forEach(
      (text2, index) => operations.push({ kind: "add", lineNumber: offset + index + 1, text: text2 })
    );
    return operations;
  }
  if (newMiddle.length === 0) {
    oldMiddle.forEach(
      (text2, index) => operations.push({ kind: "remove", lineNumber: offset + index + 1, text: text2 })
    );
    return operations;
  }
  if (oldMiddle.length * newMiddle.length > MAX_LCS_CELLS) {
    oldMiddle.forEach(
      (text2, index) => operations.push({ kind: "remove", lineNumber: offset + index + 1, text: text2 })
    );
    newMiddle.forEach(
      (text2, index) => operations.push({ kind: "add", lineNumber: offset + index + 1, text: text2 })
    );
    return operations;
  }
  const rows = oldMiddle.length + 1;
  const columns = newMiddle.length + 1;
  const table = new Uint32Array(rows * columns);
  for (let i2 = oldMiddle.length - 1; i2 >= 0; i2--) {
    for (let j2 = newMiddle.length - 1; j2 >= 0; j2--) {
      table[i2 * columns + j2] = oldMiddle[i2] === newMiddle[j2] ? (table[(i2 + 1) * columns + (j2 + 1)] ?? 0) + 1 : Math.max(table[(i2 + 1) * columns + j2] ?? 0, table[i2 * columns + (j2 + 1)] ?? 0);
    }
  }
  let i = 0;
  let j = 0;
  while (i < oldMiddle.length && j < newMiddle.length) {
    if (oldMiddle[i] === newMiddle[j]) {
      operations.push({ kind: "context", lineNumber: offset + j + 1, text: oldMiddle[i] });
      i++;
      j++;
    } else if ((table[(i + 1) * columns + j] ?? 0) >= (table[i * columns + (j + 1)] ?? 0)) {
      operations.push({ kind: "remove", lineNumber: offset + i + 1, text: oldMiddle[i] });
      i++;
    } else {
      operations.push({ kind: "add", lineNumber: offset + j + 1, text: newMiddle[j] });
      j++;
    }
  }
  while (i < oldMiddle.length) {
    operations.push({ kind: "remove", lineNumber: offset + i + 1, text: oldMiddle[i] });
    i++;
  }
  while (j < newMiddle.length) {
    operations.push({ kind: "add", lineNumber: offset + j + 1, text: newMiddle[j] });
    j++;
  }
  return operations;
}
function selectHunks(operations, context, maxLines) {
  const keep = /* @__PURE__ */ new Set();
  operations.forEach((operation, index) => {
    if (operation.kind === "context") return;
    for (let offset = -context; offset <= context; offset++) {
      const target = index + offset;
      if (target >= 0 && target < operations.length) keep.add(target);
    }
  });
  const lines = [];
  let truncated = false;
  const indices = [...keep].sort((a, b) => a - b);
  for (const index of indices) {
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
    lines.push(operations[index]);
  }
  return { lines, truncated };
}

// src/tools/fs/edit-file.ts
function createEditFileTool(deps) {
  return defineTool({
    name: "edit_file",
    description: "Replace an exact string in an existing file. `old_string` must match the file byte-for-byte including indentation, and must be unique unless `replace_all` is set. Include a few surrounding lines to make it unique. This is the preferred way to change existing code \u2014 it keeps diffs minimal.",
    risk: "write",
    input: z.object({
      path: z.string().min(1).describe("Path to the existing file"),
      old_string: z.string().min(1).describe("Exact text to replace, including indentation"),
      new_string: z.string().describe("Replacement text"),
      replace_all: z.boolean().default(false).describe("Replace every occurrence instead of requiring a unique match")
    }),
    summarise: (input) => `Edit ${input.path}`,
    escalate: (input) => deps.warnOnSecretWrite && scanForSecrets(input.new_string, input.path).length > 0 ? "destructive" : void 0,
    async execute(input, context) {
      if (input.old_string === input.new_string) {
        return fail("old_string and new_string are identical \u2014 there is nothing to change.");
      }
      const absolute = await deps.guard.resolve(input.path, context.cwd);
      const display2 = deps.guard.display(absolute);
      let original;
      try {
        original = await readFile(absolute, "utf8");
      } catch (error) {
        if (isNotFound(error)) {
          return fail(`File not found: ${display2}. Use \`write_file\` to create a new file.`);
        }
        if (error.code === "EISDIR") {
          return fail(`${display2} is a directory.`);
        }
        throw error;
      }
      const usesCrlf = /\r\n/.test(original);
      const normalised = usesCrlf ? original.replace(/\r\n/g, "\n") : original;
      const needle = input.old_string.replace(/\r\n/g, "\n");
      const replacement = input.new_string.replace(/\r\n/g, "\n");
      const occurrences = countOccurrences(normalised, needle);
      if (occurrences === 0) {
        return fail(diagnoseMiss(normalised, needle, display2));
      }
      if (occurrences > 1 && !input.replace_all) {
        return fail(
          `old_string occurs ${occurrences} times in ${display2}. Add surrounding context to make it unique, or set replace_all: true to change all ${occurrences}.`
        );
      }
      const updated = input.replace_all ? normalised.split(needle).join(replacement) : replaceFirst(normalised, needle, replacement);
      if (updated === normalised) {
        return fail(`The replacement produced no change in ${display2}.`);
      }
      await deps.journal.record(absolute);
      await writeFile(absolute, usesCrlf ? updated.replace(/\n/g, "\r\n") : updated, "utf8");
      const diff = diffLines(normalised, updated);
      const secrets = deps.warnOnSecretWrite ? scanForSecrets(replacement, input.path) : [];
      const warning = secrets.length > 0 ? `
WARNING: the replacement looks like it contains a credential (${secrets.map((secret) => secret.kind).join(", ")}). Do not commit real secrets.` : "";
      const count = input.replace_all && occurrences > 1 ? ` (${occurrences} occurrences)` : "";
      return ok(`Edited ${display2}${count}: +${diff.added} -${diff.removed}.${warning}`, {
        kind: "diff",
        path: absolute,
        created: false,
        added: diff.added,
        removed: diff.removed,
        hunks: diff.lines
      });
    }
  });
}
function countOccurrences(haystack, needle) {
  if (needle === "") return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count++;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}
function replaceFirst(haystack, needle, replacement) {
  const index = haystack.indexOf(needle);
  if (index === -1) return haystack;
  return haystack.slice(0, index) + replacement + haystack.slice(index + needle.length);
}
function diagnoseMiss(content, needle, display2) {
  const base = `old_string was not found in ${display2}.`;
  if (needle.includes("\r")) {
    return `${base} It contains carriage returns but the file uses LF endings. Send the text with plain \\n line breaks.`;
  }
  const flatten = (text2) => text2.replace(/[ \t]+/g, " ").replace(/[ \t]+$/gm, "");
  const flatNeedle = flatten(needle);
  if (flatNeedle !== needle && content.includes(flatNeedle)) {
    return `${base} The text matches except for indentation. Read the file again and copy the exact leading whitespace \u2014 the file appears to use different spacing than you sent.`;
  }
  if (flatten(content).includes(flatNeedle)) {
    const actual = findActualIndentation(content, needle);
    return `${base} The text matches apart from whitespace.${actual !== void 0 ? ` The file indents that region with ${actual}.` : ""} Re-read the file and copy the region verbatim.`;
  }
  const trimmed = needle.replace(/\n+$/, "");
  if (trimmed !== needle && content.includes(trimmed)) {
    return `${base} It matches if the trailing newline(s) are removed. Drop the trailing blank line from old_string.`;
  }
  const prefix = longestMatchingPrefix(content, needle);
  if (prefix >= 20) {
    const line = lineOf(content, content.indexOf(needle.slice(0, prefix)));
    return `${base} The first ${prefix} characters match (around line ${line}), then it diverges. Re-read that region and copy it exactly.`;
  }
  const firstLine = needle.split("\n")[0]?.trim() ?? "";
  const hint = firstLine.length > 3 && content.includes(firstLine) ? ` The line \`${truncate2(firstLine, 60)}\` does exist, so the surrounding lines differ from what you sent.` : " None of that text appears in the file. Read it first with `read_file`.";
  return `${base}${hint}`;
}
function findActualIndentation(content, needle) {
  const firstLine = needle.split("\n").find((line) => line.trim() !== "");
  if (firstLine === void 0) return void 0;
  const target = firstLine.trim();
  for (const line of content.split("\n")) {
    if (line.trim() !== target) continue;
    const indent = line.slice(0, line.length - line.trimStart().length);
    if (indent === "") return "no leading whitespace";
    const tabs = (indent.match(/\t/g) ?? []).length;
    const spaces = (indent.match(/ /g) ?? []).length;
    if (tabs > 0 && spaces === 0) return `${tabs} tab(s)`;
    if (spaces > 0 && tabs === 0) return `${spaces} space(s)`;
    return `${tabs} tab(s) and ${spaces} space(s)`;
  }
  return void 0;
}
function longestMatchingPrefix(content, needle) {
  let best = 0;
  let low = 1;
  let high = needle.length;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (content.includes(needle.slice(0, middle))) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}
function lineOf(content, index) {
  if (index < 0) return 1;
  let line = 1;
  for (let position = 0; position < index; position++) {
    if (content[position] === "\n") line++;
  }
  return line;
}
function truncate2(text2, max) {
  return text2.length > max ? `${text2.slice(0, max)}\u2026` : text2;
}
var MAX_BYTES = 8 * 1024 * 1024;
var DEFAULT_MAX_LINES = 1200;
function createReadFileTool(guard) {
  return defineTool({
    name: "read_file",
    description: "Read a text file from the workspace with line numbers. Returns at most 1200 lines; page through larger files with `offset`. Prefer `grep` when searching for something specific rather than reading whole files.",
    risk: "read",
    input: z.object({
      path: z.string().min(1).describe("Path to the file, relative to the workspace root"),
      offset: z.number().int().min(1).optional().describe("1-based line number to start from, for paging through a large file"),
      limit: z.number().int().min(1).max(2e4).optional().describe(`Maximum lines to return (default ${DEFAULT_MAX_LINES})`)
    }),
    summarise: (input) => `Read ${input.path}`,
    async execute(input, context) {
      const absolute = await guard.resolve(input.path, context.cwd);
      const display2 = guard.display(absolute);
      let info;
      try {
        info = await stat(absolute);
      } catch (error) {
        if (isNotFound(error)) {
          return fail(
            `File not found: ${display2}. Use \`glob\` to discover the correct path \u2014 do not guess.`
          );
        }
        throw error;
      }
      if (info.isDirectory()) {
        return fail(`${display2} is a directory. Use \`glob\` with a pattern like \`${display2}/**\`.`);
      }
      if (info.size === 0) return ok(`${display2} is empty (0 bytes).`);
      if (info.size > MAX_BYTES) {
        return fail(
          `${display2} is ${formatBytes(info.size)}, over the ${formatBytes(MAX_BYTES)} read limit. Use \`grep\` to find the relevant region, then read it with \`offset\`.`
        );
      }
      const handle = await open(absolute, "r");
      try {
        const buffer = Buffer.alloc(info.size);
        await handle.read(buffer, 0, info.size, 0);
        const binary = detectBinary(buffer);
        if (binary !== void 0) {
          return fail(
            `${display2} appears to be a binary file (${binary}, ${formatBytes(info.size)}). Text tools cannot read it.`
          );
        }
        const content = buffer.toString("utf8");
        const lines = content.split("\n");
        const start = (input.offset ?? 1) - 1;
        const limit = input.limit ?? DEFAULT_MAX_LINES;
        if (start >= lines.length) {
          return fail(
            `Offset ${input.offset} is past the end of ${display2}, which has ${lines.length} lines.`
          );
        }
        const end = Math.min(start + limit, lines.length);
        const width = String(end).length;
        const body = lines.slice(start, end).map((line, index) => `${String(start + index + 1).padStart(width, " ")}\u2502${line}`).join("\n");
        const notes = [];
        if (start > 0) notes.push(`lines 1-${start} omitted`);
        if (end < lines.length) {
          notes.push(`${lines.length - end} more lines \u2014 continue with offset: ${end + 1}`);
        }
        const header = `${display2} (${lines.length} lines${notes.length > 0 ? `; ${notes.join("; ")}` : ""})`;
        return ok(`${header}
${body}`);
      } finally {
        await handle.close();
      }
    }
  });
}
function detectBinary(buffer) {
  const magic = [
    ["PNG", [137, 80, 78, 71]],
    ["JPEG", [255, 216, 255]],
    ["GIF", [71, 73, 70, 56]],
    ["PDF", [37, 80, 68, 70]],
    ["ZIP/JAR/office", [80, 75, 3, 4]],
    ["gzip", [31, 139]],
    ["ELF executable", [127, 69, 76, 70]],
    ["WebAssembly", [0, 97, 115, 109]],
    ["Mach-O executable", [207, 250, 237, 254]]
  ];
  for (const [label, signature] of magic) {
    if (signature.every((byte, index) => buffer[index] === byte)) return label;
  }
  const window = buffer.subarray(0, Math.min(8192, buffer.length));
  return window.includes(0) ? "contains NUL bytes" : void 0;
}
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
var MAX_FILE_BYTES = 2 * 1024 * 1024;
var REGEX_TIME_BUDGET_MS = 5e3;
function createGlobTool(guard) {
  return defineTool({
    name: "glob",
    description: "Find files by glob pattern, newest first. Build/vendor directories are excluded automatically. Use this to discover paths before reading \u2014 never guess a path.",
    risk: "read",
    input: z.object({
      pattern: z.string().min(1).describe('Glob pattern relative to the workspace root, e.g. "src/**/*.ts" or "**/*.test.*"'),
      limit: z.number().int().min(1).max(1e3).default(200).describe("Maximum paths to return")
    }),
    summarise: (input) => `Find ${input.pattern}`,
    async execute(input, context) {
      const matches = await glob(input.pattern, {
        cwd: context.cwd,
        ignore: [...DEFAULT_IGNORE_GLOBS],
        nodir: true,
        dot: false,
        absolute: true,
        follow: false,
        signal: context.signal
      });
      const contained = [];
      for (const match of matches) {
        if (await guard.contains(match)) contained.push(match);
      }
      if (contained.length === 0) {
        return ok(
          `No files match "${input.pattern}". Try a broader pattern such as "**/*${extensionOf(input.pattern) ?? ""}".`
        );
      }
      const withTimes = await Promise.all(
        contained.map(async (path) => ({
          path,
          mtime: await stat(path).then((info) => info.mtimeMs).catch(() => 0)
        }))
      );
      withTimes.sort((a, b) => b.mtime - a.mtime);
      const shown = withTimes.slice(0, input.limit).map((entry) => guard.display(entry.path));
      const suffix = withTimes.length > shown.length ? `
\u2026 ${withTimes.length - shown.length} more; narrow the pattern to see them.` : "";
      return ok(`${withTimes.length} file(s) matching "${input.pattern}":
${shown.join("\n")}${suffix}`, {
        kind: "list",
        title: input.pattern,
        items: shown,
        total: withTimes.length
      });
    }
  });
}
function createGrepTool(guard) {
  return defineTool({
    name: "grep",
    description: "Search file contents with a JavaScript regular expression, returning matching lines with paths and line numbers. Prefer this over reading whole files when looking for a symbol, string or pattern.",
    risk: "read",
    input: z.object({
      pattern: z.string().min(1).describe("JavaScript regular expression"),
      path: z.string().optional().describe("Directory to search within, relative to the workspace root. Defaults to the whole workspace."),
      include: z.string().optional().describe('Glob restricting which files to search, e.g. "*.ts" or "**/*.py"'),
      case_sensitive: z.boolean().default(false).describe("Match case-sensitively"),
      context_lines: z.number().int().min(0).max(10).default(0).describe("Lines of surrounding context to include with each match"),
      limit: z.number().int().min(1).max(500).default(60).describe("Maximum matches to return")
    }),
    summarise: (input) => `Search for /${input.pattern}/`,
    async execute(input, context) {
      let matcher;
      try {
        matcher = new RegExp(input.pattern, input.case_sensitive ? "" : "i");
      } catch (error) {
        return fail(
          `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}. Escape regex metacharacters ( ) [ ] { } + * ? ^ $ | . \\ if you meant them literally.`
        );
      }
      const searchRoot = input.path !== void 0 ? await guard.resolve(input.path, context.cwd) : context.cwd;
      const filePattern = buildFilePattern(input.include);
      const candidates = await glob(filePattern, {
        cwd: searchRoot,
        ignore: [...DEFAULT_IGNORE_GLOBS],
        nodir: true,
        absolute: true,
        follow: false,
        signal: context.signal
      });
      const results = [];
      const filesWithMatches = /* @__PURE__ */ new Set();
      let scanned = 0;
      let skipped = 0;
      let truncated = false;
      const startedAt = Date.now();
      for (const file of candidates) {
        if (results.length >= input.limit) {
          truncated = true;
          break;
        }
        if (context.signal.aborted) break;
        if (Date.now() - startedAt > REGEX_TIME_BUDGET_MS) {
          truncated = true;
          break;
        }
        if (!await guard.contains(file)) continue;
        const info = await stat(file).catch(() => void 0);
        if (!info || info.size > MAX_FILE_BYTES) {
          if (info) skipped++;
          continue;
        }
        const lines = await readTextLines(file);
        if (lines === void 0) {
          skipped++;
          continue;
        }
        scanned++;
        const display2 = relative(searchRoot, file).split(/[/\\]/).join("/") || guard.display(file);
        for (let index = 0; index < lines.length; index++) {
          const line = lines[index];
          if (!matcher.test(line)) continue;
          filesWithMatches.add(display2);
          if (input.context_lines > 0) {
            const from = Math.max(0, index - input.context_lines);
            const to = Math.min(lines.length - 1, index + input.context_lines);
            const block = [];
            for (let cursor = from; cursor <= to; cursor++) {
              const marker = cursor === index ? ":" : "-";
              block.push(`${display2}${marker}${cursor + 1}${marker}${truncateLine(lines[cursor])}`);
            }
            results.push(block.join("\n"));
          } else {
            results.push(`${display2}:${index + 1}:${truncateLine(line)}`);
          }
          if (results.length >= input.limit) {
            truncated = true;
            break;
          }
        }
      }
      if (results.length === 0) {
        const scope = input.include !== void 0 ? ` in files matching "${input.include}"` : "";
        return ok(
          `No matches for /${input.pattern}/${scope} (${scanned} file(s) searched). Try a looser pattern, or use \`glob\` to confirm the files exist.`
        );
      }
      const separator = input.context_lines > 0 ? "\n--\n" : "\n";
      const header = `${results.length} match(es) in ${filesWithMatches.size} file(s)${truncated ? " (truncated)" : ""}:`;
      const footer = truncated ? "\n\nResult limit reached \u2014 narrow the pattern or set a higher limit." : "";
      const skippedNote = skipped > 0 ? `
(${skipped} binary or oversized file(s) skipped.)` : "";
      return ok(`${header}
${results.join(separator)}${footer}${skippedNote}`);
    }
  });
}
function buildFilePattern(include) {
  if (include === void 0 || include.trim() === "") return "**/*";
  const pattern = include.trim();
  if (pattern.includes("/")) return pattern;
  return `**/${pattern}`;
}
async function readTextLines(path) {
  const handle = await open(path, "r").catch(() => void 0);
  if (!handle) return void 0;
  try {
    const info = await handle.stat();
    const buffer = Buffer.alloc(info.size);
    if (info.size > 0) await handle.read(buffer, 0, info.size, 0);
    if (buffer.subarray(0, Math.min(8192, buffer.length)).includes(0)) return void 0;
    return buffer.toString("utf8").split("\n");
  } catch {
    return void 0;
  } finally {
    await handle.close().catch(() => {
    });
  }
}
function truncateLine(line) {
  const collapsed = line.replace(/\t/g, "  ");
  return collapsed.length > 300 ? `${collapsed.slice(0, 300)}\u2026` : collapsed;
}
function extensionOf(pattern) {
  const match = /\.([a-z0-9]+)$/i.exec(pattern);
  return match ? `.${match[1]}` : void 0;
}
function createWriteFileTool(deps) {
  return defineTool({
    name: "write_file",
    description: "Create a file, or replace an existing file\u2019s entire contents. Parent directories are created automatically. To change part of an existing file use `edit_file` instead \u2014 it produces a minimal diff and cannot accidentally drop unrelated code.",
    risk: "write",
    input: z.object({
      path: z.string().min(1).describe("Path to the file, relative to the workspace root"),
      content: z.string().describe("Full contents to write")
    }),
    summarise: (input) => `Write ${input.path}`,
    escalate: (input) => deps.warnOnSecretWrite && scanForSecrets(input.content, input.path).length > 0 ? "destructive" : void 0,
    async execute(input, context) {
      const absolute = await deps.guard.resolve(input.path, context.cwd);
      const display2 = deps.guard.display(absolute);
      const existing = await readIfPresent(absolute);
      if (existing === void 0) {
        const info = await statIfPresent(absolute);
        if (info?.isDirectory() === true) {
          return fail(`${display2} is a directory, not a file.`);
        }
      }
      const content = normaliseTrailingNewline(input.content);
      await deps.journal.record(absolute);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, content, "utf8");
      const created = existing === void 0;
      const diff = diffLines(existing ?? "", content);
      const lineCount = content === "" ? 0 : content.split("\n").length;
      const secrets = deps.warnOnSecretWrite ? scanForSecrets(content, input.path) : [];
      const warning = secrets.length > 0 ? `
WARNING: this content looks like it contains ${secrets.length} credential(s) (${secrets.map((secret) => `${secret.kind} on line ${secret.line}`).join(", ")}). Do not commit real secrets; use an environment variable or a .env file that is gitignored.` : "";
      const summary = created ? `Created ${display2} (${lineCount} lines).` : `Updated ${display2} (+${diff.added} -${diff.removed}).`;
      return ok(`${summary}${warning}`, {
        kind: "diff",
        path: absolute,
        created,
        added: diff.added,
        removed: diff.removed,
        hunks: diff.lines
      });
    }
  });
}
function createAppendFileTool(deps) {
  return defineTool({
    name: "append_file",
    description: "Append content to the end of a file, creating it if absent. Use this to build a large document in sections: write the first part with `write_file`, then append the rest. This avoids output-token truncation on very long files.",
    risk: "write",
    input: z.object({
      path: z.string().min(1).describe("Path to the file, relative to the workspace root"),
      content: z.string().describe("Content to append")
    }),
    summarise: (input) => `Append to ${input.path}`,
    escalate: (input) => deps.warnOnSecretWrite && scanForSecrets(input.content, input.path).length > 0 ? "destructive" : void 0,
    async execute(input, context) {
      const absolute = await deps.guard.resolve(input.path, context.cwd);
      const display2 = deps.guard.display(absolute);
      const existing = await readIfPresent(absolute);
      await deps.journal.record(absolute);
      await mkdir(dirname(absolute), { recursive: true });
      const separator = existing !== void 0 && existing !== "" && !existing.endsWith("\n") ? "\n" : "";
      const next = normaliseTrailingNewline(`${existing ?? ""}${separator}${input.content}`);
      await writeFile(absolute, next, "utf8");
      const appendedLines = input.content === "" ? 0 : input.content.split("\n").length;
      const total = next === "" ? 0 : next.split("\n").length;
      return ok(
        `Appended ${appendedLines} lines to ${display2} (now ${total} lines).`,
        {
          kind: "diff",
          path: absolute,
          created: existing === void 0,
          added: appendedLines,
          removed: 0,
          hunks: diffLines(existing ?? "", next).lines
        }
      );
    }
  });
}
async function readIfPresent(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return void 0;
    if (error.code === "EISDIR") return void 0;
    throw error;
  }
}
async function statIfPresent(path) {
  try {
    return await stat(path);
  } catch {
    return void 0;
  }
}
function normaliseTrailingNewline(content) {
  if (content === "") return "";
  return `${content.replace(/\n+$/, "")}
`;
}
var MAX_BUFFER = 8 * 1024 * 1024;
var GIT_TIMEOUT_MS = 3e4;
async function runGit(args, cwd, signal) {
  return new Promise((resolve2) => {
    execFile(
      "git",
      // `--no-pager` and a fixed config keep output machine-parseable
      // regardless of the user's global git configuration.
      ["--no-pager", "-c", "color.ui=false", "-c", "core.quotepath=false", ...args],
      { cwd, maxBuffer: MAX_BUFFER, timeout: GIT_TIMEOUT_MS, signal, encoding: "utf8" },
      (error, stdout, stderr) => {
        const code = error?.code ?? (error ? 1 : 0);
        resolve2({
          ok: !error,
          stdout: stdout.toString(),
          stderr: stderr.toString(),
          code: typeof code === "number" ? code : null
        });
      }
    );
  });
}
function explain(run, cwd) {
  const message = `${run.stderr}
${run.stdout}`.trim();
  if (/not a git repository/i.test(message)) {
    return `${cwd} is not a git repository. Run \`git init\` first, or work in a directory that is one.`;
  }
  if (/does not have any commits yet|unknown revision/i.test(message)) {
    return "The repository has no commits yet, so there is no history to compare against.";
  }
  if (/detected dubious ownership/i.test(message)) {
    return `Git refuses to operate on ${cwd} because it is owned by another user. This is a safety feature; the user must add it to safe.directory themselves.`;
  }
  if (/could not read Username|terminal prompts disabled|Authentication failed/i.test(message)) {
    return "Git needs credentials that are not available non-interactively. Ask the user to configure a credential helper; do not retry.";
  }
  return message === "" ? `git exited with code ${run.code ?? "unknown"}.` : message;
}
function createGitTools(guard) {
  const gitStatus = defineTool({
    name: "git_status",
    description: "Show the working tree status: staged, modified and untracked files, plus the current branch.",
    risk: "read",
    input: z.object({
      cwd: z.string().optional().describe("Repository directory, relative to the workspace root")
    }),
    summarise: () => "Check git status",
    async execute(input, context) {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);
      const status2 = await runGit(["status", "--porcelain=v1", "--branch"], cwd, context.signal);
      if (!status2.ok) return fail(explain(status2, cwd));
      const text2 = status2.stdout.trim();
      return ok(text2 === "" ? "Working tree clean." : text2);
    }
  });
  const gitDiff = defineTool({
    name: "git_diff",
    description: "Show changes as a unified diff. By default shows unstaged changes; set `staged` for the index. Restrict to a path to keep the output small.",
    risk: "read",
    input: z.object({
      staged: z.boolean().default(false).describe("Diff the index against HEAD instead of the working tree"),
      path: z.string().optional().describe("Limit the diff to this path"),
      stat_only: z.boolean().default(false).describe("Return only a per-file summary of changes"),
      cwd: z.string().optional().describe("Repository directory, relative to the workspace root")
    }),
    summarise: (input) => input.staged ? "Diff staged changes" : "Diff working tree",
    async execute(input, context) {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);
      const args = ["diff"];
      if (input.staged) args.push("--cached");
      if (input.stat_only) args.push("--stat");
      if (input.path !== void 0) {
        args.push("--", input.path);
      }
      const diff = await runGit(args, cwd, context.signal);
      if (!diff.ok) return fail(explain(diff, cwd));
      const text2 = diff.stdout.trim();
      return ok(text2 === "" ? input.staged ? "No staged changes." : "No unstaged changes." : text2);
    }
  });
  const gitLog = defineTool({
    name: "git_log",
    description: "Show recent commit history.",
    risk: "read",
    input: z.object({
      count: z.number().int().min(1).max(200).default(20).describe("Number of commits to show"),
      path: z.string().optional().describe("Limit history to this path"),
      cwd: z.string().optional().describe("Repository directory, relative to the workspace root")
    }),
    summarise: () => "Read git log",
    async execute(input, context) {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);
      const args = ["log", `-${input.count}`, "--format=%h %ad %an: %s", "--date=short"];
      if (input.path !== void 0) args.push("--", input.path);
      const log = await runGit(args, cwd, context.signal);
      if (!log.ok) return fail(explain(log, cwd));
      const text2 = log.stdout.trim();
      return ok(text2 === "" ? "No commits yet." : text2);
    }
  });
  const gitCommit = defineTool({
    name: "git_commit",
    description: "Create a commit from the currently staged changes. Stage specific files with `paths` first, or set `add_all` to stage everything \u2014 prefer naming paths so unrelated work in progress is not swept in.",
    // `destructive` because a commit is externally meaningful and, combined with
    // a later push, hard to walk back. It always requires confirmation.
    risk: "destructive",
    input: z.object({
      message: z.string().min(3).describe("Commit message. First line should be a concise summary."),
      paths: z.array(z.string()).default([]).describe("Specific paths to stage before committing"),
      add_all: z.boolean().default(false).describe("Stage every change in the repository (use sparingly)"),
      cwd: z.string().optional().describe("Repository directory, relative to the workspace root")
    }),
    summarise: (input) => `Commit: ${input.message.split("\n")[0]}`,
    async execute(input, context) {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);
      if (input.paths.length > 0) {
        for (const path of input.paths) await guard.resolve(path, cwd);
        const add = await runGit(["add", "--", ...input.paths], cwd, context.signal);
        if (!add.ok) return fail(explain(add, cwd));
      } else if (input.add_all) {
        const add = await runGit(["add", "-A"], cwd, context.signal);
        if (!add.ok) return fail(explain(add, cwd));
      }
      const staged = await runGit(["diff", "--cached", "--name-only"], cwd, context.signal);
      if (!staged.ok) return fail(explain(staged, cwd));
      if (staged.stdout.trim() === "") {
        return fail(
          "Nothing is staged, so there is nothing to commit. Stage files by passing `paths`, or set add_all: true."
        );
      }
      const commit = await runGit(["commit", "-m", input.message], cwd, context.signal);
      if (!commit.ok) return fail(explain(commit, cwd));
      const files = staged.stdout.trim().split("\n").length;
      return ok(`${commit.stdout.trim()}
(${files} file(s) committed)`);
    }
  });
  const gitBranch = defineTool({
    name: "git_branch",
    description: "Create or switch to a branch. Reports the branch that is now checked out.",
    risk: "write",
    input: z.object({
      name: z.string().min(1).regex(
        /^[A-Za-z0-9._\/-]+$/,
        "Branch names may contain letters, digits, dot, underscore, slash and hyphen only"
      ).describe("Branch name"),
      create: z.boolean().default(true).describe("Create the branch if it does not exist"),
      cwd: z.string().optional().describe("Repository directory, relative to the workspace root")
    }),
    summarise: (input) => `Switch to branch ${input.name}`,
    async execute(input, context) {
      const cwd = await guard.resolveCwd(input.cwd, context.cwd);
      if (input.name.startsWith("-") || input.name.includes("..") || input.name.endsWith(".lock")) {
        return fail(`"${input.name}" is not a valid branch name.`);
      }
      const exists = await runGit(
        ["rev-parse", "--verify", "--quiet", `refs/heads/${input.name}`],
        cwd,
        context.signal
      );
      if (exists.ok && exists.stdout.trim() !== "") {
        const checkout = await runGit(["checkout", input.name], cwd, context.signal);
        if (!checkout.ok) return fail(explain(checkout, cwd));
        return ok(`Switched to existing branch "${input.name}".`);
      }
      if (!input.create) {
        return fail(`Branch "${input.name}" does not exist and create is false.`);
      }
      const created = await runGit(["checkout", "-b", input.name], cwd, context.signal);
      if (!created.ok) return fail(explain(created, cwd));
      return ok(`Created and switched to branch "${input.name}".`);
    }
  });
  return [
    eraseTool(gitStatus),
    eraseTool(gitDiff),
    eraseTool(gitLog),
    eraseTool(gitCommit),
    eraseTool(gitBranch)
  ];
}

// src/tools/registry.ts
var ToolRegistry = class {
  constructor(options) {
    this.options = options;
  }
  #tools = /* @__PURE__ */ new Map();
  register(tool) {
    if (this.#tools.has(tool.name)) {
      throw new AresError(`A tool named "${tool.name}" is already registered.`, {
        code: "INTERNAL",
        hint: "Tool names must be unique. MCP tools are namespaced as `<server>__<tool>`."
      });
    }
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(tool.name)) {
      throw new AresError(`Invalid tool name "${tool.name}".`, {
        code: "INTERNAL",
        hint: "Use 1-64 characters: letters, digits, underscore or hyphen, starting with a letter."
      });
    }
    this.#tools.set(tool.name, eraseTool(tool));
  }
  /** Register an already-erased tool, used by the MCP adapter. */
  registerErased(tool) {
    if (this.#tools.has(tool.name)) {
      throw new AresError(`A tool named "${tool.name}" is already registered.`, { code: "INTERNAL" });
    }
    this.#tools.set(tool.name, tool);
  }
  /** Remove a tool, e.g. when an MCP server disconnects. */
  unregister(name) {
    return this.#tools.delete(name);
  }
  get(name) {
    return this.#tools.get(name);
  }
  has(name) {
    return this.#tools.has(name);
  }
  list() {
    return [...this.#tools.values()];
  }
  names() {
    return [...this.#tools.keys()];
  }
  /** Wire-format definitions for the provider, sorted for stable prompt caching. */
  specs() {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: zodToJsonSchema(tool.input)
    })).sort((a, b) => a.name.localeCompare(b.name));
  }
  /**
   * Effective risk of a specific invocation.
   *
   * `escalate` may only raise the tier. A tool cannot declare `destructive` and
   * then quietly downgrade itself to `read` for some inputs — the previous
   * `isDangerous()` hook could do exactly that, and returning `false` bypassed
   * the prompt entirely.
   */
  riskOf(name, rawInput) {
    const tool = this.#tools.get(name);
    if (!tool) return "destructive";
    const declared = tool.risk;
    if (!tool.escalate) return declared;
    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) return declared;
    try {
      const escalated = tool.escalate(parsed.data);
      if (escalated === void 0) return declared;
      return RISK_ORDER[escalated] > RISK_ORDER[declared] ? escalated : declared;
    } catch {
      return RISK_ORDER[declared] > RISK_ORDER["execute"] ? declared : "execute";
    }
  }
  /** One-line description of a call for the UI and the permission dialog. */
  summarise(name, rawInput) {
    const tool = this.#tools.get(name);
    if (!tool) return name;
    if (!tool.summarise) return `${name}(${describeKeys(rawInput)})`;
    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) return `${name}(${describeKeys(rawInput)})`;
    try {
      return tool.summarise(parsed.data);
    } catch {
      return name;
    }
  }
  /**
   * Validate input, run the tool under a deadline, and normalise the result.
   *
   * Never throws: a tool failure is a `ToolResult` with `isError: true`, because
   * the agent loop must feed the failure back to the model as a tool result to
   * keep the transcript well-formed. Throwing would break tool_use/tool_result
   * pairing and make the next provider call invalid.
   */
  async execute(name, rawInput, options) {
    const tool = this.#tools.get(name);
    if (!tool) {
      const suggestion = closestName(name, this.names());
      return fail(
        `Unknown tool "${name}".${suggestion !== void 0 ? ` Did you mean "${suggestion}"?` : ""} Available tools: ${this.names().join(", ")}.`
      );
    }
    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 8).map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`).join("\n");
      return fail(`Invalid arguments for ${name}:
${issues}

Correct the arguments and call it again.`);
    }
    const timeoutMs = options.timeoutMs ?? this.options.defaultTimeoutMs;
    const startedAt = Date.now();
    try {
      const result = await withTimeout(
        timeoutMs,
        async (signal) => {
          const context = { ...options.context, signal, timeoutMs };
          return tool.execute(parsed.data, context);
        },
        `Tool ${name}`,
        options.context.signal
      );
      this.options.logger.debug("Tool completed.", {
        tool: name,
        ms: Date.now() - startedAt,
        isError: result.isError
      });
      return this.#bound(result, name);
    } catch (thrown) {
      const error = toAresError(thrown, "TOOL_FAILED");
      if (error.code === "AGENT_ABORTED") {
        return fail(`${name} was interrupted by the user.`);
      }
      if (error.code === "PROVIDER_TIMEOUT") {
        return fail(
          `${name} did not finish within ${Math.round(timeoutMs / 1e3)}s and was cancelled. Narrow the request, or raise \`tools.timeoutMs\`.`
        );
      }
      this.options.logger.warn("Tool threw.", { tool: name, code: error.code, error: error.message });
      return fail(error.hint !== void 0 ? `${error.message}
${error.hint}` : error.message);
    }
  }
  /** Truncate an oversized result, keeping both ends — the tail usually matters. */
  #bound(result, name) {
    const limit = this.options.maxResultChars;
    if (result.content.length <= limit) return result;
    const headSize = Math.floor(limit * 0.6);
    const tailSize = limit - headSize;
    const omitted = result.content.length - limit;
    const content = [
      result.content.slice(0, headSize),
      `

\u2026 [${omitted.toLocaleString()} characters omitted by ARES: ${name} returned ${result.content.length.toLocaleString()} characters, over the ${limit.toLocaleString()} limit. Narrow the request \u2014 use a line range, a tighter pattern, or a more specific path.] \u2026

`,
      result.content.slice(result.content.length - tailSize)
    ].join("");
    this.options.logger.debug("Truncated oversized tool result.", {
      tool: name,
      original: result.content.length,
      limit
    });
    return { ...result, content };
  }
};
function describeKeys(input) {
  if (typeof input !== "object" || input === null) return "";
  return Object.keys(input).join(", ");
}
function closestName(input, candidates) {
  let best;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const score = distance(input, candidate);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return bestScore <= Math.max(2, Math.floor(input.length / 3)) ? best : void 0;
}
function distance(a, b) {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}
var SENSITIVE_ENV2 = [
  /^AWS_(SECRET|SESSION|ACCESS_KEY)/i,
  /TOKEN$/i,
  /^GH_TOKEN$/i,
  /SECRET/i,
  /PASSWORD/i,
  /^JIRA_/i,
  /_API_KEY$/i,
  /^OPENAI_/i,
  /^ANTHROPIC_/i,
  /^NPM_TOKEN$/i,
  /^ARES_/i
];
var CREDENTIAL_ALLOWED = /^\s*(git|gh|glab|npm|pnpm|yarn|aws|az|gcloud|docker|kubectl|terraform)\b/;
var MAX_OUTPUT_BYTES = 100 * 1024;
function createExecuteCommandTool(deps) {
  return defineTool({
    name: "execute_command",
    description: `Run a shell command in the workspace and return its output. The host OS is "${process.platform}" \u2014 use platform-appropriate commands. Commands are killed after ${Math.round(deps.timeoutMs / 1e3)}s. Long-running processes (servers, watchers) will not survive: start those yourself outside ARES.`,
    risk: "execute",
    input: z.object({
      command: z.string().min(1).describe("The shell command to run"),
      cwd: z.string().optional().describe("Working directory, relative to the workspace root. Defaults to the workspace root.")
    }),
    summarise: (input) => `Run ${input.command}`,
    escalate: (input) => {
      const assessment = assessCommand(input.command);
      return assessment.risk;
    },
    async execute(input, context) {
      const cwd = await deps.guard.resolveCwd(input.cwd, context.cwd);
      const timeoutMs = Math.min(context.timeoutMs, deps.timeoutMs);
      const isWindows = process.platform === "win32";
      const startedAt = Date.now();
      const child = spawn(input.command, {
        cwd,
        env: buildEnv(input.command),
        shell: true,
        // POSIX: run in its own process group so the whole tree can be killed,
        // including anything the command backgrounded. On Windows `detached`
        // opens a console window per command, so it is not used there.
        detached: !isWindows,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });
      const stdout = new OutputBuffer(MAX_OUTPUT_BYTES);
      const stderr = new OutputBuffer(MAX_OUTPUT_BYTES);
      child.stdout?.on("data", (chunk) => stdout.push(chunk));
      child.stderr?.on("data", (chunk) => stderr.push(chunk));
      const killTree = (signal) => {
        try {
          if (!isWindows && child.pid !== void 0) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch {
          try {
            child.kill(signal);
          } catch {
          }
        }
      };
      const state = { outcome: "exit" };
      const timer = setTimeout(() => {
        state.outcome = "timeout";
        killTree("SIGTERM");
        setTimeout(() => killTree("SIGKILL"), 5e3).unref?.();
      }, timeoutMs);
      timer.unref?.();
      const onAbort = () => {
        state.outcome = "aborted";
        killTree("SIGTERM");
        setTimeout(() => killTree("SIGKILL"), 2e3).unref?.();
      };
      context.signal.addEventListener("abort", onAbort, { once: true });
      const exitCode2 = await new Promise((resolve2) => {
        child.once("error", (error) => {
          state.outcome = "spawn-error";
          state.spawnError = error;
          resolve2(null);
        });
        child.once("close", (code) => resolve2(code));
      }).finally(() => {
        clearTimeout(timer);
        context.signal.removeEventListener("abort", onAbort);
      });
      const durationMs = Date.now() - startedAt;
      const combined = joinOutput(stdout, stderr);
      const truncated = stdout.truncated || stderr.truncated;
      if (state.outcome === "spawn-error") {
        const message = state.spawnError?.message ?? "unknown error";
        const notFound = /ENOENT|not found|not recognized/i.test(message);
        return fail(
          `Failed to start the command: ${message}.${notFound ? " The executable is not on PATH \u2014 check it is installed." : ""}`
        );
      }
      if (state.outcome === "aborted") {
        return fail(`Command interrupted by the user after ${formatDuration(durationMs)}.
${combined}`);
      }
      if (state.outcome === "timeout") {
        return fail(
          `Command exceeded the ${formatDuration(timeoutMs)} limit and was terminated.
${combined}

If this is a long-running process (a server or watcher), it cannot run here \u2014 describe the command for the user to run instead.`,
          { kind: "command", command: input.command, exitCode: null, durationMs, output: combined, truncated }
        );
      }
      const display2 = {
        kind: "command",
        command: input.command,
        exitCode: exitCode2,
        durationMs,
        output: combined,
        truncated
      };
      if (exitCode2 === 0) {
        return ok(combined === "" ? "(command produced no output)" : combined, display2);
      }
      return fail(`Exit code ${exitCode2 ?? "unknown"} after ${formatDuration(durationMs)}.
${combined}`, display2);
    }
  });
}
function buildEnv(command) {
  const allowCredentials = CREDENTIAL_ALLOWED.test(command);
  const env2 = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === void 0) continue;
    if (key.startsWith("ARES_")) continue;
    if (!allowCredentials && SENSITIVE_ENV2.some((pattern) => pattern.test(key))) continue;
    env2[key] = value;
  }
  env2["GIT_TERMINAL_PROMPT"] = "0";
  env2["GIT_ASKPASS"] = env2["GIT_ASKPASS"] ?? "echo";
  env2["CI"] = env2["CI"] ?? "1";
  env2["DEBIAN_FRONTEND"] = "noninteractive";
  env2["PAGER"] = "cat";
  env2["GIT_PAGER"] = "cat";
  return env2;
}
function joinOutput(stdout, stderr) {
  const out = stdout.toString();
  const err = stderr.toString();
  if (err === "") return out;
  if (out === "") return err;
  return `${out}
--- stderr ---
${err}`;
}
var OutputBuffer = class {
  constructor(limit) {
    this.limit = limit;
  }
  #head = [];
  #headBytes = 0;
  #tail = [];
  #tailBytes = 0;
  #dropped = 0;
  get truncated() {
    return this.#dropped > 0;
  }
  push(chunk) {
    const headLimit = Math.floor(this.limit * 0.4);
    if (this.#headBytes < headLimit) {
      const room = headLimit - this.#headBytes;
      const slice = chunk.subarray(0, Math.min(room, chunk.length));
      this.#head.push(slice);
      this.#headBytes += slice.length;
      if (slice.length === chunk.length) return;
      chunk = chunk.subarray(slice.length);
    }
    this.#tail.push(chunk);
    this.#tailBytes += chunk.length;
    const tailLimit = this.limit - headLimit;
    while (this.#tailBytes > tailLimit && this.#tail.length > 1) {
      const evicted = this.#tail.shift();
      if (!evicted) break;
      this.#tailBytes -= evicted.length;
      this.#dropped += evicted.length;
    }
  }
  toString() {
    const head = Buffer.concat(this.#head).toString("utf8");
    const tail = Buffer.concat(this.#tail).toString("utf8");
    if (this.#dropped === 0) return `${head}${tail}`;
    return `${head}
\u2026 [${this.#dropped.toLocaleString()} bytes of output omitted] \u2026
${tail}`;
  }
};

// src/tools/index.ts
function createToolset(deps) {
  const { config, guard, journal, logger } = deps;
  const registry2 = new ToolRegistry({
    defaultTimeoutMs: config.tools.timeoutMs,
    maxResultChars: config.tools.maxResultChars,
    logger: logger.child({ component: "tools" })
  });
  const writeDeps = {
    guard,
    journal,
    warnOnSecretWrite: config.security.warnOnSecretWrite
  };
  registry2.register(createReadFileTool(guard));
  registry2.register(createWriteFileTool(writeDeps));
  registry2.register(createEditFileTool(writeDeps));
  registry2.register(createAppendFileTool(writeDeps));
  registry2.register(createGlobTool(guard));
  registry2.register(createGrepTool(guard));
  for (const tool of createGitTools(guard)) registry2.registerErased(tool);
  const denied = new Set(config.tools.deny);
  if (!denied.has("execute_command")) {
    registry2.register(
      createExecuteCommandTool({ guard, timeoutMs: config.tools.commandTimeoutMs })
    );
  } else {
    logger.info("execute_command is denied by configuration; shell access is unavailable.");
  }
  for (const name of denied) {
    if (registry2.unregister(name)) logger.debug("Tool denied by configuration.", { tool: name });
  }
  return { registry: registry2, journal };
}
var MAX_CHECKPOINTS_PER_WORKSPACE = 50;
var checkpointSchema = z.object({
  version: z.literal(1),
  name: z.string(),
  workspace: z.string(),
  createdAt: z.string(),
  provider: z.string(),
  model: z.string(),
  messageCount: z.number(),
  messages: z.array(
    z.object({
      role: z.enum(["user", "assistant"]),
      content: z.array(
        z.discriminatedUnion("type", [
          z.object({ type: z.literal("text"), text: z.string() }),
          z.object({
            type: z.literal("tool_use"),
            id: z.string(),
            name: z.string(),
            input: z.record(z.string(), z.unknown())
          }),
          z.object({
            type: z.literal("tool_result"),
            toolUseId: z.string(),
            toolName: z.string(),
            content: z.string(),
            isError: z.boolean()
          })
        ])
      )
    })
  )
});
function createCheckpointStore(logger, directory) {
  const baseDir = join(resolveAppPaths().state, "checkpoints");
  function dirFor(workspace) {
    return join(baseDir, workspaceId(workspace));
  }
  function fileFor(workspace, name) {
    return join(dirFor(workspace), `${sanitiseName(name)}.json`);
  }
  return {
    async save(workspace, name, messages, meta) {
      const dir = dirFor(workspace);
      await mkdir(dir, { recursive: true, mode: 448 });
      const existing = await listFiles(dir);
      if (existing.length >= MAX_CHECKPOINTS_PER_WORKSPACE) {
        const sorted = await sortedCheckpoints(dir, existing);
        const toRemove = sorted.slice(0, existing.length - MAX_CHECKPOINTS_PER_WORKSPACE + 1);
        for (const file of toRemove) {
          await rm(join(dir, file), { force: true }).catch(() => {
          });
        }
      }
      const checkpoint2 = {
        version: 1,
        name,
        workspace,
        createdAt: (/* @__PURE__ */ new Date()).toISOString(),
        provider: meta.provider,
        model: meta.model,
        messageCount: messages.length,
        messages
      };
      await writeJsonAtomic(fileFor(workspace, name), checkpoint2, { mode: 384 });
      logger.debug("Checkpoint saved.", { workspace, name, messages: messages.length });
    },
    async restore(workspace, name) {
      const path = fileFor(workspace, name);
      const raw = await readJson(path, (error) => {
        logger.warn("Checkpoint file is corrupt.", { path, error });
      });
      if (raw === void 0) return void 0;
      const parsed = checkpointSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn("Checkpoint does not match expected schema.", {
          path,
          issue: parsed.error.issues[0]?.message
        });
        return void 0;
      }
      return parsed.data.messages;
    },
    async list(workspace) {
      const dir = dirFor(workspace);
      const files = await listFiles(dir);
      const summaries = [];
      for (const file of files) {
        try {
          const content = await readFile(join(dir, file), "utf8");
          const data = JSON.parse(content);
          summaries.push({
            name: typeof data["name"] === "string" ? data["name"] : file.replace(".json", ""),
            createdAt: typeof data["createdAt"] === "string" ? data["createdAt"] : "unknown",
            messageCount: typeof data["messageCount"] === "number" ? data["messageCount"] : 0,
            provider: typeof data["provider"] === "string" ? data["provider"] : "unknown",
            model: typeof data["model"] === "string" ? data["model"] : "unknown"
          });
        } catch {
        }
      }
      return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async remove(workspace, name) {
      const path = fileFor(workspace, name);
      try {
        await rm(path, { force: true });
        return true;
      } catch {
        return false;
      }
    }
  };
}
function sanitiseName(name) {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "unnamed";
}
async function listFiles(dir) {
  try {
    const entries = await readdir(dir);
    return entries.filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
}
async function sortedCheckpoints(dir, files) {
  const withTime = [];
  for (const file of files) {
    try {
      const content = await readFile(join(dir, file), "utf8");
      const data = JSON.parse(content);
      withTime.push({ file, time: data.createdAt ?? "" });
    } catch {
      withTime.push({ file, time: "" });
    }
  }
  return withTime.sort((a, b) => a.time.localeCompare(b.time)).map((e) => e.file);
}

// src/cli/bootstrap.ts
function createAppContext(options) {
  const logger = createLogger(
    loggerOptionsFromEnv({
      consoleLevel: options.debug === true ? "debug" : options.quiet === true ? "error" : "warn"
    })
  );
  const paths = resolveAppPaths();
  return {
    logger,
    config: createConfigService(createFileConfigStore(logger, paths.config), logger),
    trust: createTrustStore(logger),
    sessions: createSessionStore(logger),
    checkpoints: createCheckpointStore(logger),
    workspaceRoot: options.workspace ?? process.cwd(),
    options,
    version: "1.0.0"
  };
}
async function buildAgentSession(options) {
  const { app, mode } = options;
  const config = await app.config.load();
  const logger = app.logger;
  const guard = await WorkspaceGuard.create(app.workspaceRoot, config.security.confineToWorkspace);
  if (!guard.enforced) {
    logger.warn(
      "Workspace confinement is disabled (security.confineToWorkspace=false). File tools can reach the entire filesystem."
    );
  }
  const provider2 = createProvider(config, logger);
  const journal = new ChangeJournal(
    logger.child({ component: "undo" }),
    join(resolveAppPaths().cache, "undo")
  );
  const { registry: registry2 } = createToolset({ config, guard, journal, logger });
  const mcp = new McpManager(registry2, logger.child({ component: "mcp" }));
  const mcpReports = app.options.noMcp === true ? [] : await mcp.connectAll(config);
  const permissions2 = new PermissionBroker({
    autoApprove: config.tools.autoApprove,
    // Interactive sessions confirm anything that mutates the workspace.
    // One-shot and workflow modes auto-approve writes (there is nobody to ask)
    // but still confirm `execute` and `destructive` through the caller's
    // prompter, which is what makes unattended runs safe by default.
    promptAbove: options.promptAbove ?? (mode === "interactive" ? "read" : "write"),
    prompter: options.prompter,
    logger: logger.child({ component: "permissions" })
  });
  const executor = new ToolExecutor({
    registry: registry2,
    permissions: permissions2,
    logger: logger.child({ component: "tools" }),
    commandTimeoutMs: config.tools.commandTimeoutMs
  });
  const contextManager = new ContextManager(
    {
      contextWindow: activeContextWindow(config),
      ratio: config.agent.contextBudgetRatio,
      reservedForOutput: config.agent.maxTokens
    },
    logger.child({ component: "context" })
  );
  const projectInstructions = await loadProjectInstructions(guard.root, logger);
  const systemPrompt = buildSystemPrompt({
    mode,
    workspaceRoot: guard.root,
    providerLabel: provider2.id,
    model: provider2.model,
    availableTools: registry2.names(),
    ...projectInstructions !== void 0 ? { projectInstructions } : {},
    ...options.extraPrompt !== void 0 ? { extra: options.extraPrompt } : {}
  });
  const loop = new AgentLoop({
    provider: provider2,
    registry: registry2,
    executor,
    contextManager,
    logger: logger.child({ component: "agent" }),
    systemPrompt,
    maxIterations: config.agent.maxIterations,
    maxTokens: config.agent.maxTokens,
    temperature: config.agent.temperature,
    stallLimit: config.agent.stallLimit,
    extensionRatio: config.agent.extensionRatio,
    maxExtensions: config.agent.maxExtensions,
    toolContext: { workspaceRoot: guard.root, cwd: guard.root, logger },
    toolTimeoutMs: config.tools.timeoutMs
  });
  const session = {
    loop,
    registry: registry2,
    provider: provider2,
    permissions: permissions2,
    contextManager,
    journal,
    guard,
    config,
    systemPrompt,
    mcpReports,
    switchModel(newProvider, newSystemPrompt) {
      session.provider = newProvider;
      session.systemPrompt = newSystemPrompt;
      loop.reconfigure(newProvider, newSystemPrompt);
    },
    async dispose() {
      await mcp.disconnectAll();
      await journal.dispose();
      await logger.flush();
    }
  };
  return session;
}
async function ensureWorkspaceTrusted(app, ask) {
  const config = await app.config.load();
  if (!config.security.requireWorkspaceTrust) return;
  const guard = await WorkspaceGuard.create(app.workspaceRoot, false);
  if (await app.trust.isTrusted(guard.root)) return;
  if (!await ask(guard.root)) {
    throw new AresError("Workspace not trusted.", {
      code: "WORKSPACE_UNTRUSTED",
      hint: "ARES will not read, write or execute anything here. Start it in a directory you trust."
    });
  }
  await app.trust.trust(guard.root);
}
init_bedrock_models();

// src/slash/types.ts
function parseSlash(input) {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return void 0;
  const tokens = [];
  let current = "";
  let quote;
  for (const character of trimmed.slice(1)) {
    if (quote !== void 0) {
      if (character === quote) quote = void 0;
      else current += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (current !== "") {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (current !== "") tokens.push(current);
  const name = tokens[0];
  if (name === void 0 || name === "") return void 0;
  return { name: name.toLowerCase(), argv: tokens.slice(1) };
}
var SlashRegistry = class {
  #commands = /* @__PURE__ */ new Map();
  #aliases = /* @__PURE__ */ new Map();
  register(command) {
    this.#commands.set(command.name, command);
    for (const alias of command.aliases ?? []) this.#aliases.set(alias, command.name);
  }
  get(name) {
    return this.#commands.get(name) ?? this.#commands.get(this.#aliases.get(name) ?? "");
  }
  list() {
    return [...this.#commands.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  /** Closest command name, for "did you mean" on a typo. */
  suggest(name) {
    let best;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of [...this.#commands.keys(), ...this.#aliases.keys()]) {
      const score = distance2(name, candidate);
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    return bestScore <= 2 ? best : void 0;
  }
};
function distance2(a, b) {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}

// src/slash/builtins.ts
var help = {
  name: "help",
  aliases: ["?"],
  summary: "List the available commands",
  usage: "/help",
  async execute(context) {
    const lines = ["**Commands**", ""];
    for (const command of registry.list()) {
      lines.push(`- \`/${command.name}\` \u2014 ${command.summary}`);
    }
    lines.push(
      "",
      "**Keys**",
      "",
      "- `Esc` interrupt the current turn, or cancel a prompt",
      "- `Ctrl+Z` undo the last group of file changes",
      "- `Ctrl+C` exit",
      "- `Tab` complete a slash command",
      "- `\u2191`/`\u2193` recall previous input"
    );
    context.print(lines.join("\n"));
  }
};
var clear = {
  name: "clear",
  summary: "Start a fresh conversation and discard the saved session",
  usage: "/clear",
  async execute(context) {
    context.session.loop.clearHistory();
    await context.app.sessions.clear(context.session.guard.root);
    context.resetTranscript();
    context.notice("Conversation cleared.");
  }
};
var compact2 = {
  name: "compact",
  summary: "Drop older messages to free context, keeping recent work",
  usage: "/compact [keep]",
  async execute(context) {
    const requested = Number.parseInt(context.argv[0] ?? "", 10);
    const keep = Number.isFinite(requested) && requested > 1 ? requested : 6;
    const removed = context.session.loop.compactHistory(keep);
    context.notice(
      removed === 0 ? `Nothing to compact \u2014 the conversation is already ${context.session.loop.history.length} messages.` : `Dropped ${removed} older message(s); kept the most recent ${context.session.loop.history.length}.`
    );
  }
};
var resume = {
  name: "resume",
  summary: "Reload the previous conversation for this workspace",
  usage: "/resume",
  async execute(context) {
    const saved = await context.app.sessions.load(context.session.guard.root);
    if (!saved || saved.messages.length === 0) {
      context.notice("No saved session for this workspace.");
      return;
    }
    context.session.loop.setHistory(saved.messages);
    context.notice(
      `Resumed ${saved.messages.length} message(s) from ${new Date(saved.updatedAt).toLocaleString()}. Older content is trimmed automatically if it does not fit.`
    );
  }
};
var usage = {
  name: "usage",
  aliases: ["cost"],
  summary: "Show token usage and context utilisation",
  usage: "/usage",
  async execute(context) {
    const account = context.session.loop;
    const tokens = context.session.contextManager.estimateTranscriptTokens(account.history);
    const overhead = context.session.contextManager.overheadTokens(
      context.session.systemPrompt,
      context.session.registry.specs()
    );
    const window = context.session.provider.contextWindow;
    const utilisation = context.session.contextManager.utilisation(
      tokens + overhead,
      context.session.systemPrompt,
      context.session.registry.specs()
    );
    const lines = [
      "**Context**",
      "",
      "```",
      `model             ${context.session.provider.model}`,
      `context window    ${formatTokens(window)} tokens`,
      `transcript        ${formatTokens(tokens)} tokens (${account.history.length} messages)`,
      `prompt overhead   ${formatTokens(overhead)} tokens (system prompt + ${context.session.registry.names().length} tool schemas)`,
      `utilisation       ${Math.round(utilisation * 100)}% of the usable budget`,
      "```",
      "",
      "Token counts for the transcript are estimated from character length. Per-turn figures reported by the provider appear in the status line."
    ];
    context.print(lines.join("\n"));
  }
};
var tools = {
  name: "tools",
  summary: "List the tools available in this session",
  usage: "/tools",
  async execute(context) {
    const grouped = /* @__PURE__ */ new Map();
    for (const tool of context.session.registry.list()) {
      const bucket = grouped.get(tool.risk) ?? [];
      bucket.push(tool.name);
      grouped.set(tool.risk, bucket);
    }
    const order = Object.keys(RISK_ORDER);
    const lines = ["**Tools**", ""];
    for (const risk of order) {
      const names = grouped.get(risk);
      if (!names || names.length === 0) continue;
      lines.push(`- **${risk}**: ${names.sort().join(", ")}`);
    }
    const mcp = context.session.mcpReports;
    if (mcp.length > 0) {
      lines.push("", "**MCP servers**", "");
      for (const report of mcp) {
        lines.push(
          `- \`${report.name}\` \u2014 ${report.connected ? `${report.toolCount} tool(s), ${report.detail}` : `not connected: ${report.detail}`}`
        );
      }
    }
    context.print(lines.join("\n"));
  }
};
var provider = {
  name: "provider",
  aliases: ["changeprovider", "model"],
  summary: "Switch the active LLM provider",
  usage: "/provider [bedrock|ollama|ollama-cloud|gateway]",
  async execute(context) {
    const config = await context.app.config.load();
    const requested = context.argv[0]?.toLowerCase();
    let target;
    if (requested !== void 0) {
      if (!PROVIDER_IDS.includes(requested)) {
        context.error(`Unknown provider "${requested}". Available: ${PROVIDER_IDS.join(", ")}.`);
        return;
      }
      target = requested;
    } else {
      const options = describeProviders(config).map((entry) => ({
        key: entry.id,
        label: `${entry.label}${entry.active ? " (current)" : ""}`,
        detail: entry.ready ? entry.detail : `not configured \u2014 ${entry.detail}`
      }));
      const chosen = await context.select("Select a provider", options, `Current: ${config.provider}`);
      target = chosen.key;
    }
    if (target === config.provider) {
      context.notice(`Already using ${target}.`);
      return;
    }
    await context.app.config.set("provider", target);
    try {
      const newConfig = await context.app.config.reload();
      const newProvider = createProvider(newConfig, context.app.logger);
      const newPrompt = buildSystemPrompt({
        mode: "interactive",
        workspaceRoot: context.session.guard.root,
        providerLabel: newProvider.id,
        model: newProvider.model,
        availableTools: context.session.registry.names()
      });
      context.session.switchModel(newProvider, newPrompt);
      context.notice(`Switched to ${target} (${newProvider.model}). Next message uses the new provider.`);
    } catch (error) {
      context.notice(
        `Provider set to ${target} but could not activate now: ${error instanceof Error ? error.message : String(error)}. It will apply on next restart.`
      );
    }
  }
};
var configCommand = {
  name: "config",
  summary: "View or change configuration, including credentials",
  usage: "/config [view | set <key> <value> | jira | github | azure]",
  async execute(context) {
    const action = context.argv[0]?.toLowerCase();
    if (action === void 0) {
      const chosen = await context.select(
        "What would you like to configure?",
        [
          { key: "view", label: "View current configuration" },
          { key: "jira", label: "Jira credentials" },
          { key: "github", label: "GitHub token" },
          { key: "azure", label: "Azure DevOps credentials" }
        ],
        "Credentials are stored with file mode 0600"
      );
      await runConfigTarget(context, chosen.key);
      return;
    }
    if (action === "set") {
      const key = context.argv[1];
      const value = context.argv.slice(2).join(" ");
      if (key === void 0 || value === "") {
        context.error("Usage: /config set <key> <value>");
        return;
      }
      try {
        await context.app.config.set(key, coerceConfigValue(key, value));
        context.notice(`Set ${key}.`);
      } catch (error) {
        context.error(formatUserError(error));
      }
      return;
    }
    await runConfigTarget(context, action);
  }
};
async function runConfigTarget(context, target) {
  const config = await context.app.config.load();
  if (target === "view") {
    const snapshot = await context.app.config.redactedSnapshot();
    context.print(["**Configuration**", "", "```json", JSON.stringify(snapshot, null, 2), "```"].join("\n"));
    return;
  }
  if (target === "jira") {
    const answers = await context.form("Jira", [
      { key: "baseUrl", label: "Jira URL", hint: "e.g. https://your-org.atlassian.net", optional: true },
      { key: "email", label: "Account email", optional: true },
      { key: "token", label: "API token", hint: "id.atlassian.com/manage/api-tokens", secret: true, optional: true },
      { key: "defaultProject", label: "Default project key", hint: "e.g. ENG", optional: true }
    ]);
    for (const [field, value] of Object.entries(answers)) {
      if (value !== "") await context.app.config.set(`jira.${field}`, value);
    }
    context.notice("Jira configured.");
    return;
  }
  if (target === "github") {
    const answers = await context.form("GitHub", [
      { key: "token", label: "Personal access token", hint: "needs the repo scope", secret: true }
    ]);
    if (answers["token"] !== void 0 && answers["token"] !== "") {
      await context.app.config.set("github.token", answers["token"]);
      context.notice(`GitHub token saved (${maskSecret(answers["token"])}).`);
    }
    return;
  }
  if (target === "azure" || target === "azuredevops") {
    const answers = await context.form("Azure DevOps", [
      { key: "orgUrl", label: "Organisation URL", hint: "e.g. https://dev.azure.com/your-org" },
      { key: "pat", label: "Personal access token", hint: "Code read/write + PR threads", secret: true }
    ]);
    if (answers["orgUrl"] !== void 0 && answers["orgUrl"] !== "") {
      await context.app.config.set("azureDevOps.orgUrl", answers["orgUrl"]);
    }
    if (answers["pat"] !== void 0 && answers["pat"] !== "") {
      await context.app.config.set("azureDevOps.pat", answers["pat"]);
    }
    context.notice("Azure DevOps configured.");
    return;
  }
  context.error(
    `Unknown target "${target}". Use /config view, /config set <key> <value>, or /config jira|github|azure.
Active provider: ${config.provider}.`
  );
}
var undo = {
  name: "undo",
  summary: "Revert the last group of file changes",
  usage: "/undo",
  async execute(context) {
    const result = await context.session.journal.undo();
    if (!result) {
      context.notice("Nothing to undo.");
      return;
    }
    const parts = [];
    if (result.restored.length > 0) {
      parts.push(`restored ${result.restored.map((path) => display(context, path)).join(", ")}`);
    }
    if (result.deleted.length > 0) {
      parts.push(`deleted ${result.deleted.map((path) => display(context, path)).join(", ")}`);
    }
    context.notice(`Undid "${result.label}": ${parts.join("; ") || "no changes"}.`);
    for (const failure of result.failed) {
      context.error(`Could not undo ${display(context, failure.path)}: ${failure.reason}`);
    }
  }
};
var permissions = {
  name: "permissions",
  summary: "Show and reset the approvals granted this session",
  usage: "/permissions [reset]",
  async execute(context) {
    if (context.argv[0] === "reset") {
      context.session.permissions.clearGrants();
      context.notice("Session approvals cleared. You will be asked again.");
      return;
    }
    const grants = context.session.permissions.grants();
    if (grants.length === 0) {
      context.notice("No approvals granted this session.");
      return;
    }
    context.print(
      [
        "**Approved for this session**",
        "",
        ...grants.map((grant) => `- \`${grant}\``),
        "",
        "Clear them with `/permissions reset`. Destructive actions are never remembered."
      ].join("\n")
    );
  }
};
var status = {
  name: "status",
  summary: "Show session, provider and workspace details",
  usage: "/status",
  async execute(context) {
    const config = await context.app.config.load();
    const health = await context.session.provider.healthCheck(context.signal);
    const totals = context.session.loop.history.length;
    const cost = estimateCost(context.session.provider.model, { inputTokens: 0, outputTokens: 0 });
    context.print(
      [
        "**Session**",
        "",
        "```",
        `workspace         ${context.session.guard.root}`,
        `confinement       ${context.session.guard.enforced ? "enforced" : "DISABLED"}`,
        `provider          ${context.session.provider.id} (${health.ok ? "reachable" : `unreachable: ${health.detail}`})`,
        `model             ${context.session.provider.model}`,
        `context window    ${formatTokens(context.session.provider.contextWindow)} tokens`,
        `pricing known     ${cost === void 0 ? "no \u2014 cost is not estimated" : "yes"}`,
        `messages          ${totals}`,
        `tools             ${context.session.registry.names().length}`,
        `undo depth        ${context.session.journal.depth}`,
        `config file       ${context.app.config.storePath}`,
        `audit log         ${auditPathFor(context.session.guard.root)}`,
        `max iterations    ${config.agent.maxIterations}`,
        "```"
      ].join("\n")
    );
  }
};
var models = {
  name: "models",
  aliases: ["model"],
  summary: "List and switch models for the current provider",
  usage: "/models [model-id]",
  async execute(context) {
    const config = await context.app.config.load();
    const currentProvider = config.provider;
    const requestedModel = context.argv[0];
    if (requestedModel !== void 0 && requestedModel !== "") {
      const configKey2 = modelConfigKey(currentProvider);
      if (configKey2 === void 0) {
        context.error(`Provider "${currentProvider}" does not support model switching.`);
        return;
      }
      await context.app.config.set(configKey2, requestedModel);
      if (currentProvider === "bedrock") {
        await context.app.config.set("bedrock.contextWindow", contextWindowForModel(requestedModel));
      }
      await hotSwapModel(context, requestedModel);
      return;
    }
    context.setStatus("Fetching models\u2026");
    const modelOptions = await getModelsForProvider(currentProvider, config, context);
    if (modelOptions === void 0) return;
    if (modelOptions.length === 0) {
      context.error(`No models available for provider "${currentProvider}".`);
      return;
    }
    const currentModel = context.session.provider.model;
    const chosen = await context.select(
      `Select a model (${currentProvider})`,
      modelOptions,
      `Current: ${currentModel}`
    );
    if (chosen.key === currentModel) {
      context.notice(`Already using ${currentModel}.`);
      return;
    }
    const configKey = modelConfigKey(currentProvider);
    if (configKey === void 0) return;
    await context.app.config.set(configKey, chosen.key);
    if (currentProvider === "bedrock") {
      await context.app.config.set("bedrock.contextWindow", contextWindowForModel(chosen.key));
    }
    await hotSwapModel(context, chosen.key);
  }
};
function modelConfigKey(provider2) {
  switch (provider2) {
    case "bedrock":
      return "bedrock.model";
    case "ollama":
      return "ollama.model";
    case "ollama-cloud":
      return "ollamaCloud.model";
    case "gateway":
      return "gateway.model";
    default:
      return void 0;
  }
}
async function hotSwapModel(context, modelId) {
  try {
    const config = await context.app.config.reload();
    const newProvider = createProvider(config, context.app.logger);
    const newPrompt = buildSystemPrompt({
      mode: "interactive",
      workspaceRoot: context.session.guard.root,
      providerLabel: newProvider.id,
      model: newProvider.model,
      availableTools: context.session.registry.names()
    });
    context.session.switchModel(newProvider, newPrompt);
    context.notice(`Switched to \`${modelId}\`. The next message will use this model.`);
  } catch (error) {
    context.error(
      `Model persisted but could not activate: ${error instanceof Error ? error.message : String(error)}. It will apply on next restart.`
    );
  }
}
async function getModelsForProvider(provider2, config, context) {
  switch (provider2) {
    case "bedrock": {
      try {
        const bedrockModels = await listBedrockModels({
          region: config.bedrock.region,
          profile: config.bedrock.profile,
          logger: context.app.logger
        });
        return bedrockModels.map((m) => ({
          key: m.modelId,
          label: m.name,
          detail: `${m.provider} \xB7 ${m.kind}`
        }));
      } catch (error) {
        context.error(
          `Failed to list Bedrock models: ${error instanceof Error ? error.message : String(error)}
Check your AWS credentials: aws sts get-caller-identity`
        );
        return void 0;
      }
    }
    case "ollama":
    case "ollama-cloud": {
      const baseUrl = provider2 === "ollama" ? config.ollama.baseUrl : config.ollamaCloud.baseUrl;
      try {
        const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(1e4) });
        if (!response.ok) {
          context.error(`Ollama returned HTTP ${response.status}. Is it running?`);
          return void 0;
        }
        const body = await response.json();
        const ollamaModels = body.models ?? [];
        if (ollamaModels.length === 0) {
          context.error("No models pulled in Ollama. Run `ollama pull <model>` first.");
          return void 0;
        }
        return ollamaModels.filter((m) => typeof m.name === "string").map((m) => ({
          key: m.name,
          label: m.name,
          ...m.size !== void 0 ? { detail: `${(m.size / 1e9).toFixed(1)} GB` } : {}
        }));
      } catch (error) {
        context.error(
          `Cannot reach Ollama at ${baseUrl}. ${error instanceof Error ? error.message : ""}
Start it with: ollama serve`
        );
        return void 0;
      }
    }
    case "gateway": {
      context.notice(
        "The gateway provider has no model discovery. Set it directly:\n  /models <model-id>\n  or: ares config set gateway.model <model-id>"
      );
      return void 0;
    }
    default:
      return [];
  }
}
var checkpoint = {
  name: "checkpoint",
  aliases: ["save", "cp"],
  summary: "Save or restore a named conversation checkpoint",
  usage: "/checkpoint [save <name> | restore <name> | list | delete <name>]",
  async execute(context) {
    const action = context.argv[0]?.toLowerCase();
    const name = context.argv.slice(1).join(" ").trim() || context.argv[1];
    if (action === void 0 || action === "list") {
      const items = await context.app.checkpoints.list(context.session.guard.root);
      if (items.length === 0) {
        context.notice("No checkpoints saved yet. They are created automatically after each turn, or manually with `/checkpoint save <name>`.");
        return;
      }
      if (action === void 0) {
        const chosen = await context.select(
          "Checkpoints \u2014 select to restore",
          items.map((item) => ({
            key: item.name,
            label: `${item.name} (${item.messageCount} msgs)`,
            detail: new Date(item.createdAt).toLocaleString()
          })),
          `${items.length} checkpoint(s) \xB7 Enter to restore \xB7 Esc to cancel`
        );
        const messages = await context.app.checkpoints.restore(context.session.guard.root, chosen.key);
        if (!messages) {
          context.error(`Could not load "${chosen.key}".`);
          return;
        }
        context.session.loop.setHistory(messages);
        context.notice(`Restored "${chosen.key}" (${messages.length} messages).`);
        return;
      }
      const lines = ["**Checkpoints**", ""];
      for (const item of items) {
        const date = new Date(item.createdAt).toLocaleString();
        lines.push(`- \`${item.name}\` \u2014 ${item.messageCount} messages, ${date}`);
      }
      lines.push("", "`/checkpoint restore <name>` or just `/checkpoint` to pick interactively.");
      context.print(lines.join("\n"));
      return;
    }
    if (action === "save") {
      if (!name) {
        context.error("Usage: /checkpoint save <name>");
        return;
      }
      const messages = context.session.loop.history;
      if (messages.length === 0) {
        context.error("Nothing to save \u2014 the conversation is empty.");
        return;
      }
      await context.app.checkpoints.save(context.session.guard.root, name, messages, {
        provider: context.session.provider.id,
        model: context.session.provider.model
      });
      context.notice(`Checkpoint "${name}" saved (${messages.length} messages).`);
      return;
    }
    if (action === "restore") {
      if (!name) {
        const items = await context.app.checkpoints.list(context.session.guard.root);
        if (items.length === 0) {
          context.notice("No checkpoints to restore.");
          return;
        }
        const chosen = await context.select(
          "Restore a checkpoint",
          items.map((item) => ({
            key: item.name,
            label: item.name,
            detail: `${item.messageCount} msgs \xB7 ${new Date(item.createdAt).toLocaleString()}`
          }))
        );
        const messages2 = await context.app.checkpoints.restore(context.session.guard.root, chosen.key);
        if (!messages2) {
          context.error(`Checkpoint "${chosen.key}" could not be loaded.`);
          return;
        }
        context.session.loop.setHistory(messages2);
        context.notice(`Restored checkpoint "${chosen.key}" (${messages2.length} messages).`);
        return;
      }
      const messages = await context.app.checkpoints.restore(context.session.guard.root, name);
      if (!messages) {
        context.error(`Checkpoint "${name}" not found. Run /checkpoint list to see available ones.`);
        return;
      }
      context.session.loop.setHistory(messages);
      context.notice(`Restored checkpoint "${name}" (${messages.length} messages). The conversation is now at that point.`);
      return;
    }
    if (action === "delete" || action === "rm") {
      if (!name) {
        context.error("Usage: /checkpoint delete <name>");
        return;
      }
      const removed = await context.app.checkpoints.remove(context.session.guard.root, name);
      if (removed) context.notice(`Checkpoint "${name}" deleted.`);
      else context.error(`Checkpoint "${name}" not found.`);
      return;
    }
    context.error(`Unknown action "${action}". Use: save, restore, list, or delete.`);
  }
};
var exportChat = {
  name: "export",
  summary: "Export the conversation to a markdown or JSON file",
  usage: "/export [path] [--json]",
  async execute(context) {
    const messages = context.session.loop.history;
    if (messages.length === 0) {
      context.error("Nothing to export \u2014 the conversation is empty.");
      return;
    }
    const asJson = context.argv.includes("--json");
    const pathArg = context.argv.find((a) => a !== "--json" && a !== "");
    const defaultName = asJson ? "ares-chat-export.json" : "ares-chat-export.md";
    const outputPath = pathArg ?? defaultName;
    const absolute = await context.session.guard.resolve(outputPath, context.session.guard.root);
    if (asJson) {
      const data = {
        exported: (/* @__PURE__ */ new Date()).toISOString(),
        workspace: context.session.guard.root,
        provider: context.session.provider.id,
        model: context.session.provider.model,
        messageCount: messages.length,
        messages: messages.map((msg) => ({
          role: msg.role,
          content: msg.content.map((block) => {
            if (block.type === "text") return { type: "text", text: block.text };
            if (block.type === "tool_use") return { type: "tool_use", name: block.name, input: block.input };
            if (block.type === "tool_result") return { type: "tool_result", tool: block.toolName, content: block.content.slice(0, 2e3), isError: block.isError };
            return block;
          })
        }))
      };
      const { writeFile: fsWrite2 } = await import('node:fs/promises');
      await fsWrite2(absolute, JSON.stringify(data, null, 2), "utf8");
      context.notice(`Exported ${messages.length} messages as JSON to \`${outputPath}\`.`);
      return;
    }
    const lines = [
      `# ARES Chat Export`,
      "",
      `- **Date:** ${(/* @__PURE__ */ new Date()).toISOString()}`,
      `- **Workspace:** ${context.session.guard.root}`,
      `- **Provider:** ${context.session.provider.id}`,
      `- **Model:** ${context.session.provider.model}`,
      `- **Messages:** ${messages.length}`,
      "",
      "---",
      ""
    ];
    for (const msg of messages) {
      if (msg.role === "user") {
        lines.push(`## User`);
        lines.push("");
      } else {
        lines.push(`## Assistant`);
        lines.push("");
      }
      for (const block of msg.content) {
        if (block.type === "text") {
          lines.push(block.text);
          lines.push("");
        } else if (block.type === "tool_use") {
          lines.push(`> **Tool call:** \`${block.name}\``);
          const inputStr = JSON.stringify(block.input, null, 2);
          if (inputStr.length < 500) {
            lines.push("> ```json");
            lines.push(`> ${inputStr.split("\n").join("\n> ")}`);
            lines.push("> ```");
          } else {
            lines.push(`> (${inputStr.length} chars of input)`);
          }
          lines.push("");
        } else if (block.type === "tool_result") {
          const label = block.isError ? "\u274C Error" : "\u2714 Result";
          lines.push(`> **${label}** from \`${block.toolName}\``);
          const content = block.content.length > 1e3 ? `${block.content.slice(0, 1e3)}
\u2026 (truncated)` : block.content;
          lines.push(`> \`\`\``);
          lines.push(`> ${content.split("\n").join("\n> ")}`);
          lines.push(`> \`\`\``);
          lines.push("");
        }
      }
      lines.push("---");
      lines.push("");
    }
    const { writeFile: fsWrite } = await import('node:fs/promises');
    await fsWrite(absolute, lines.join("\n"), "utf8");
    context.notice(`Exported ${messages.length} messages to \`${outputPath}\`.`);
  }
};
var quit = {
  name: "quit",
  aliases: ["exit"],
  summary: "Exit ARES",
  usage: "/quit",
  async execute(context) {
    context.quit();
  }
};
function display(context, path) {
  const rel = relative(context.session.guard.root, path);
  return rel === "" || rel.startsWith("..") ? path : rel;
}
function auditPathFor(workspace) {
  return join(resolveAppPaths().state, "sessions", `${workspaceId(workspace)}.audit.txt`);
}
var registry = new SlashRegistry();
for (const command of [
  help,
  clear,
  compact2,
  resume,
  usage,
  tools,
  models,
  provider,
  configCommand,
  checkpoint,
  exportChat,
  undo,
  permissions,
  status,
  quit
]) {
  registry.register(command);
}
function builtinCommands() {
  return registry;
}
function createAuditLog(workspace, directory) {
  const dir = join(resolveAppPaths().state, "sessions");
  const path = join(dir, `${workspaceId(workspace)}.audit.txt`);
  async function append(text2) {
    try {
      await mkdir(dirname(path), { recursive: true, mode: 448 });
      await appendFile(path, text2, { encoding: "utf8", mode: 384 });
    } catch {
    }
  }
  function timestamp() {
    return (/* @__PURE__ */ new Date()).toISOString();
  }
  return {
    path,
    async logUserMessage(content) {
      const lines = [
        ``,
        `${"\u2550".repeat(72)}`,
        `[${timestamp()}] USER`,
        `${"\u2500".repeat(72)}`,
        content,
        ``
      ];
      await append(lines.join("\n"));
    },
    async logAssistantResponse(entry) {
      const cost = estimateCost(entry.model, entry.usage);
      const lines = [
        `[${timestamp()}] ASSISTANT (${entry.provider}/${entry.model})`,
        `${"\u2500".repeat(72)}`,
        entry.content,
        ``,
        `\u2500\u2500 USAGE \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500`,
        `  Status:         ${entry.status}`,
        `  Input tokens:   ${formatTokens(entry.usage.inputTokens)}${entry.measured ? "" : " (estimated)"}`,
        `  Output tokens:  ${formatTokens(entry.usage.outputTokens)}${entry.measured ? "" : " (estimated)"}`,
        ...entry.usage.cacheReadTokens !== void 0 ? [`  Cache tokens:   ${formatTokens(entry.usage.cacheReadTokens)}`] : [],
        `  Total tokens:   ${formatTokens(entry.usage.inputTokens + entry.usage.outputTokens)}`,
        ...cost !== void 0 ? [`  Est. cost:      $${cost.toFixed(6)}`] : [],
        `  Tool calls:     ${entry.toolCalls}`,
        `  Duration:       ${(entry.turnDurationMs / 1e3).toFixed(1)}s`,
        ``,
        `USAGE_LINE	${timestamp()}	${entry.provider}	${entry.model}	${entry.usage.inputTokens}	${entry.usage.outputTokens}	${cost?.toFixed(6) ?? "N/A"}	${entry.toolCalls}	${entry.turnDurationMs}	${entry.status}`,
        ``
      ];
      await append(lines.join("\n"));
    },
    async logEvent(event) {
      await append(`[${timestamp()}] EVENT: ${event}
`);
    }
  };
}

// src/cli/chat-controller.ts
var ChatController = class {
  constructor(app, session, commands) {
    this.app = app;
    this.session = session;
    this.commands = commands;
    this.#audit = createAuditLog(session.guard.root);
    void this.#audit.logEvent(
      `Session started \u2014 provider: ${session.provider.id}, model: ${session.provider.model}, workspace: ${session.guard.root}`
    );
  }
  #committed = [];
  #live = [];
  #streaming = "";
  #busy = false;
  #statusLabel = "";
  #turnStartedAt;
  #pending;
  #pendingResolver;
  #inputHistory = [];
  #exited = false;
  #account = new TokenAccount();
  #contextUsed = 0;
  #turnAbort;
  #listeners = /* @__PURE__ */ new Set();
  #keyCounter = 0;
  #snapshot;
  #audit;
  /** Path to the audit log file, exposed for /status. */
  get auditPath() {
    return this.#audit.path;
  }
  /* ── Subscription ─────────────────────────────────────────────────────── */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  snapshot() {
    this.#snapshot ??= {
      committed: this.#committed,
      live: this.#live,
      streaming: this.#streaming,
      busy: this.#busy,
      statusLabel: this.#statusLabel,
      turnStartedAt: this.#turnStartedAt,
      pending: this.#pending,
      status: this.#buildStatus(),
      inputHistory: this.#inputHistory,
      exited: this.#exited
    };
    return this.#snapshot;
  }
  #emit() {
    this.#snapshot = void 0;
    for (const listener of this.#listeners) listener();
  }
  /* ── Seeding, before the first turn ──────────────────────────────────── */
  /** Add a startup notice, e.g. an MCP connection result. */
  pushNotice(text2) {
    this.#push({ kind: "notice", text: text2 });
  }
  /** Add a startup error, e.g. an MCP server that failed to connect. */
  pushError(text2) {
    this.#push({ kind: "error", text: text2 });
  }
  /* ── Input ────────────────────────────────────────────────────────────── */
  /** Handle a line of user input: a slash command or a prompt for the agent. */
  async submit(input) {
    const text2 = input.trim();
    if (text2 === "" || this.#busy) return;
    this.#inputHistory = [...this.#inputHistory.filter((entry) => entry !== text2), text2].slice(-100);
    this.#push({ kind: "user", text: text2 });
    const parsed = parseSlash(text2);
    if (parsed !== void 0) {
      await this.#runSlash(parsed.name, parsed.argv, text2);
      return;
    }
    await this.#runTurn(text2);
  }
  /** Interrupt the current turn, or cancel the open prompt. */
  interrupt() {
    if (this.#pending !== void 0) {
      this.#resolvePending(new Error("cancelled"), true);
      return;
    }
    if (this.#busy) {
      this.#statusLabel = "Interrupting\u2026";
      this.session.loop.abort();
      this.#turnAbort?.abort();
      this.#emit();
    }
  }
  async undo() {
    if (this.#busy) return;
    const command = this.commands.get("undo");
    if (command) await this.#runSlash(command.name, [], "/undo");
  }
  /* ── Prompt answers, called by the UI ─────────────────────────────────── */
  answerPermission(answer, note) {
    this.#resolvePending({ answer, ...note !== void 0 ? { note } : {} });
  }
  answerForm(answers) {
    this.#resolvePending(answers);
  }
  answerSelect(option) {
    this.#resolvePending(option);
  }
  answerConfirm(value) {
    this.#resolvePending(value);
  }
  cancelPrompt() {
    this.#resolvePending(new Error("cancelled"), true);
  }
  /* ── Permission prompter, handed to the broker ────────────────────────── */
  prompter = async (request) => {
    const detail = summariseInput(request.input);
    const answer = await this.#ask({
      kind: "permission",
      model: {
        toolName: request.toolName,
        summary: request.summary,
        risk: request.risk,
        reasons: request.reasons,
        detail
      }
    });
    return answer ?? { answer: "deny" };
  };
  /* ── Turn execution ───────────────────────────────────────────────────── */
  async #runTurn(text2) {
    this.#busy = true;
    this.#turnStartedAt = Date.now();
    this.#statusLabel = "";
    this.#streaming = "";
    this.#turnAbort = new AbortController();
    this.#emit();
    void this.#audit.logUserMessage(text2);
    let toolEntry;
    const callbacks = {
      onStreamEvent: (event) => {
        if (event.type === "text_delta") {
          this.#streaming += event.text;
          this.#emit();
        }
        if (event.type === "message_end" && event.usage !== void 0) {
          this.#account.record(event.usage, true);
          this.#contextUsed = this.session.contextManager.utilisation(
            event.usage.inputTokens,
            this.session.systemPrompt,
            this.session.registry.specs()
          );
          this.#emit();
        }
      },
      onIteration: () => {
        this.#flushStreaming();
      },
      onNotice: (message) => {
        this.#push({ kind: "notice", text: message });
      },
      onToolStart: (event) => {
        this.#flushStreaming();
        const item = {
          id: event.id,
          name: event.name,
          summary: event.summary,
          status: "running",
          startedAt: Date.now()
        };
        if (toolEntry === void 0) {
          const key = this.#nextKey();
          toolEntry = { key, items: [item] };
          this.#live = [...this.#live, { key, kind: "tools", tools: toolEntry.items }];
        } else {
          toolEntry.items = [...toolEntry.items, item];
          this.#replaceLive(toolEntry.key, { key: toolEntry.key, kind: "tools", tools: toolEntry.items });
        }
        this.#emit();
      },
      onToolFinish: (event) => {
        if (toolEntry === void 0) return;
        const display2 = event.result.display;
        toolEntry.items = toolEntry.items.map(
          (item) => item.id === event.id ? {
            ...item,
            status: event.result.isError ? "error" : "ok",
            durationMs: event.durationMs,
            fromCache: event.fromCache,
            ...display2?.kind === "diff" ? {
              diff: {
                path: this.session.guard.display(display2.path),
                created: display2.created,
                added: display2.added,
                removed: display2.removed,
                hunks: display2.hunks
              }
            } : {},
            ...display2?.kind === "command" ? {
              output: {
                text: display2.output,
                exitCode: display2.exitCode,
                truncated: display2.truncated
              }
            } : {}
          } : item
        );
        this.#replaceLive(toolEntry.key, { key: toolEntry.key, kind: "tools", tools: toolEntry.items });
        if (toolEntry.items.every((item) => item.status !== "running")) {
          this.#commitLive();
          toolEntry = void 0;
        }
        this.#emit();
      }
    };
    let outcome;
    try {
      outcome = await this.session.loop.run(text2, callbacks);
    } catch (error) {
      outcome = {
        status: "failed",
        iterations: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
        usageMeasured: false,
        toolCalls: 0,
        error: toAresError(error)
      };
    }
    this.#flushStreaming();
    this.#commitLive();
    this.#reportOutcome(outcome);
    const turnDuration = this.#turnStartedAt !== void 0 ? Date.now() - this.#turnStartedAt : 0;
    const assistantText = this.#getLastAssistantText();
    void this.#audit.logAssistantResponse({
      content: assistantText,
      usage: outcome.usage,
      model: this.session.provider.model,
      provider: this.session.provider.id,
      turnDurationMs: turnDuration,
      toolCalls: outcome.toolCalls,
      status: outcome.status,
      measured: outcome.usageMeasured
    });
    this.#busy = false;
    this.#statusLabel = "";
    this.#turnStartedAt = void 0;
    this.#turnAbort = void 0;
    this.#emit();
    await this.app.sessions.save(this.session.guard.root, this.session.loop.history, {
      provider: this.session.provider.id,
      model: this.session.provider.model
    }).catch(() => {
    });
    if (outcome.status === "completed" || outcome.status === "budget_exhausted") {
      const turnNumber = this.session.loop.history.filter((m) => m.role === "user").length;
      const autoName = `${String(turnNumber).padStart(3, "0")}-${slugFromHistory(this.session.loop.history)}`;
      await this.app.checkpoints.save(this.session.guard.root, autoName, this.session.loop.history, {
        provider: this.session.provider.id,
        model: this.session.provider.model
      }).catch(() => {
      });
    }
  }
  #reportOutcome(outcome) {
    switch (outcome.status) {
      case "completed":
        break;
      case "aborted":
        this.#push({ kind: "notice", text: "Interrupted." });
        break;
      case "budget_exhausted":
        this.#push({
          kind: "notice",
          text: `Stopped after ${outcome.iterations} steps (the configured limit). Raise it with \`ares config set agent.maxIterations <n>\` if this task legitimately needs more.`
        });
        break;
      case "stalled":
        this.#push({
          kind: "notice",
          text: "Stopped because the agent was repeating itself. Try a narrower request, or /clear and start again."
        });
        break;
      case "failed":
        this.#push({
          kind: "error",
          text: formatUserError(outcome.error ?? new Error("The turn failed."), {
            debug: this.app.options.debug === true
          })
        });
        break;
    }
  }
  /* ── Slash dispatch ───────────────────────────────────────────────────── */
  async #runSlash(name, argv, rawInput) {
    const command = this.commands.get(name);
    if (!command) {
      const suggestion = this.commands.suggest(name);
      this.#push({
        kind: "error",
        text: `Unknown command /${name}.${suggestion !== void 0 ? ` Did you mean /${suggestion}?` : ""} Try /help.`
      });
      return;
    }
    this.#busy = true;
    this.#statusLabel = `/${command.name}`;
    this.#turnStartedAt = Date.now();
    const abort = new AbortController();
    this.#turnAbort = abort;
    this.#emit();
    try {
      await command.execute(this.#slashContext(command, argv, rawInput, abort.signal));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#push(
        message === "cancelled" ? { kind: "notice", text: "Cancelled." } : { kind: "error", text: formatUserError(error, { debug: this.app.options.debug === true }) }
      );
    } finally {
      this.#busy = false;
      this.#statusLabel = "";
      this.#turnStartedAt = void 0;
      this.#turnAbort = void 0;
      this.#emit();
    }
  }
  #slashContext(_command, argv, rawInput, signal) {
    return {
      app: this.app,
      session: this.session,
      argv,
      rawInput,
      signal,
      print: (text2) => this.#push({ kind: "assistant", text: text2 }),
      notice: (text2) => this.#push({ kind: "notice", text: text2 }),
      error: (text2) => this.#push({ kind: "error", text: text2 }),
      resetTranscript: () => {
        this.#committed = [];
        this.#live = [];
        this.#account.reset();
        this.#contextUsed = 0;
        this.#emit();
      },
      setStatus: (text2) => {
        this.#statusLabel = text2;
        this.#emit();
      },
      form: async (title, fields) => {
        const answers = await this.#ask({ kind: "form", title, fields });
        if (answers === void 0) throw new Error("cancelled");
        return answers;
      },
      select: async (title, options, hint) => {
        const chosen = await this.#ask({
          kind: "select",
          title,
          options,
          ...hint !== void 0 ? { hint } : {}
        });
        if (chosen === void 0) throw new Error("cancelled");
        return chosen;
      },
      confirm: async (question) => await this.#ask({ kind: "confirm", question }) ?? false,
      quit: () => {
        this.#exited = true;
        this.#emit();
      }
    };
  }
  /* ── Prompt plumbing ──────────────────────────────────────────────────── */
  /** Show a modal prompt and wait. Resolves `undefined` when cancelled. */
  async #ask(prompt) {
    while (this.#pending !== void 0) {
      await this.#pendingResolver?.promise.catch(() => void 0);
    }
    const deferred = new Deferred();
    this.#pending = prompt;
    this.#pendingResolver = deferred;
    this.#emit();
    try {
      return await deferred.promise;
    } catch {
      return void 0;
    } finally {
      this.#pending = void 0;
      this.#pendingResolver = void 0;
      this.#emit();
    }
  }
  #resolvePending(value, isError = false) {
    const resolver = this.#pendingResolver;
    if (!resolver) return;
    this.#pending = void 0;
    this.#pendingResolver = void 0;
    if (isError) resolver.reject(value);
    else resolver.resolve(value);
    this.#emit();
  }
  /* ── Transcript helpers ───────────────────────────────────────────────── */
  #nextKey() {
    this.#keyCounter += 1;
    return `e${this.#keyCounter}`;
  }
  #push(entry) {
    this.#committed = [...this.#committed, { ...entry, key: this.#nextKey() }];
    this.#emit();
  }
  /** Move the streamed buffer into a committed assistant entry. */
  #flushStreaming() {
    if (this.#streaming.trim() === "") {
      this.#streaming = "";
      return;
    }
    this.#committed = [
      ...this.#committed,
      { key: this.#nextKey(), kind: "assistant", text: this.#streaming }
    ];
    this.#streaming = "";
    this.#emit();
  }
  #replaceLive(key, entry) {
    this.#live = this.#live.map((existing) => existing.key === key ? entry : existing);
  }
  #commitLive() {
    if (this.#live.length === 0) return;
    this.#committed = [...this.#committed, ...this.#live];
    this.#live = [];
  }
  /** Extract the text of the most recent assistant entries for the audit log. */
  #getLastAssistantText() {
    const parts = [];
    for (let i = this.#committed.length - 1; i >= 0; i--) {
      const entry = this.#committed[i];
      if (entry === void 0) break;
      if (entry.kind === "assistant" && entry.text !== void 0) {
        parts.unshift(entry.text);
      } else if (entry.kind === "user") {
        break;
      }
    }
    return parts.join("\n").slice(0, 1e4);
  }
  #buildStatus() {
    const total = this.#account.total;
    const cost = estimateCost(this.session.provider.model, total);
    return {
      provider: this.session.provider.id,
      model: this.session.provider.model,
      workspace: this.session.guard.root,
      version: this.app.version,
      contextUsed: this.#contextUsed,
      totalTokens: total.inputTokens + total.outputTokens,
      ...cost !== void 0 ? { cost } : {},
      measured: this.#account.fullyMeasured,
      undoDepth: this.session.journal.depth,
      busy: this.#busy,
      mcpServers: this.session.mcpReports.filter((report) => report.connected).map((report) => ({ name: report.name, tools: report.toolCount }))
    };
  }
};
function summariseInput(input) {
  const entries = Object.entries(input);
  if (entries.length === 0) return "";
  const parts = entries.slice(0, 4).map(([key, value]) => {
    const rendered = typeof value === "string" ? value : (() => {
      try {
        return JSON.stringify(value) ?? String(value);
      } catch {
        return "[unserialisable]";
      }
    })();
    const clipped = rendered.length > 120 ? `${rendered.slice(0, 120)}\u2026` : rendered;
    return `${key}=${clipped}`;
  });
  return parts.join("  ");
}
function slugFromHistory(history) {
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg?.role !== "user") continue;
    for (const block of msg.content) {
      if (block.type === "text" && block.text.trim() !== "") {
        return textToSlug(block.text);
      }
    }
  }
  return "checkpoint";
}
function textToSlug(text2) {
  return text2.trim().toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter((w) => w !== "").slice(0, 5).join("-").slice(0, 40) || "checkpoint";
}

// src/cli/commands/chat.ts
init_theme();
init_theme();
function Composer({
  busy,
  status: status2,
  startedAt,
  outputTokens,
  commands,
  history,
  onSubmit
}) {
  const [value, setValue] = useState("");
  const [cursor, setCursor] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(void 0);
  const suggestions = useMemo(() => {
    if (!value.startsWith("/") || value.includes(" ")) return [];
    const needle = value.slice(1).toLowerCase();
    return commands.filter((command) => command.name.startsWith(needle)).slice(0, 8);
  }, [value, commands]);
  useInput(
    (_input, key) => {
      if (suggestions.length > 0) {
        if (key.downArrow) {
          setCursor((current) => Math.min(current + 1, suggestions.length - 1));
          return;
        }
        if (key.upArrow) {
          setCursor((current) => Math.max(current - 1, 0));
          return;
        }
        if (key.tab) {
          const choice = suggestions[cursor];
          if (choice) {
            setValue(`/${choice.name} `);
            setCursor(0);
          }
          return;
        }
      }
      if (key.upArrow && history.length > 0) {
        const next = historyIndex === void 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(next);
        setValue(history[next] ?? "");
        return;
      }
      if (key.downArrow && historyIndex !== void 0) {
        const next = historyIndex + 1;
        if (next >= history.length) {
          setHistoryIndex(void 0);
          setValue("");
        } else {
          setHistoryIndex(next);
          setValue(history[next] ?? "");
        }
      }
    },
    { isActive: !busy }
  );
  if (busy) {
    return /* @__PURE__ */ jsx(
      WorkingIndicator,
      {
        status: status2,
        ...startedAt !== void 0 ? { startedAt } : {},
        ...outputTokens !== void 0 ? { outputTokens } : {}
      }
    );
  }
  const rule = "\u2500".repeat(Math.max(20, terminalWidth() - 1));
  const submit = (text2) => {
    const choice = suggestions[cursor];
    const resolved = choice !== void 0 && text2.startsWith("/") && !text2.includes(" ") ? `/${choice.name}` : text2;
    if (resolved.trim() === "") return;
    onSubmit(resolved);
    setValue("");
    setCursor(0);
    setHistoryIndex(void 0);
  };
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", children: [
    suggestions.length > 0 && /* @__PURE__ */ jsx(Box, { flexDirection: "column", paddingLeft: 2, children: suggestions.map((command, index) => /* @__PURE__ */ jsxs(Text, { wrap: "truncate", children: [
      /* @__PURE__ */ jsx(Text, { color: BRAND, children: index === cursor ? `${SYMBOLS.arrow} ` : "  " }),
      index === cursor ? /* @__PURE__ */ jsx(Text, { bold: true, children: `/${command.name}` }) : /* @__PURE__ */ jsx(Text, { dimColor: true, children: `/${command.name}` }),
      /* @__PURE__ */ jsx(Text, { dimColor: true, children: `  ${command.summary}` })
    ] }, command.name)) }),
    /* @__PURE__ */ jsx(Text, { dimColor: true, children: rule }),
    /* @__PURE__ */ jsxs(Box, { children: [
      /* @__PURE__ */ jsx(Text, { bold: true, color: BRAND, children: " > " }),
      /* @__PURE__ */ jsx(
        TextInput2,
        {
          value,
          onChange: (next) => {
            setValue(next);
            setCursor(0);
            setHistoryIndex(void 0);
          },
          onSubmit: submit
        }
      )
    ] }),
    /* @__PURE__ */ jsx(Text, { dimColor: true, children: rule })
  ] });
}
var WORKING_WORDS = [
  "Consulting the Oracle",
  "Dusting Ancient Scrolls",
  "Borrowing Athena's Wisdom",
  "Following Ariadne's Thread",
  "Forging with Hephaestus",
  "Lighting Prometheus' Flame",
  "Untangling the Labyrinth",
  "Decoding the Prophecy",
  "Chiseling the Details",
  "Seeking Aletheia",
  "Weaving the Threads",
  "Charting the Unknown",
  "Polishing the Marble",
  "Asking Socrates",
  "Listening to the Muses"
];
var WORKING_COLOR = "#d79921";
function WorkingIndicator({
  status: status2,
  startedAt,
  outputTokens
}) {
  const [frame, setFrame] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [wordSeed] = useState(() => Math.floor(Math.random() * WORKING_WORDS.length));
  useEffect(() => {
    const timer = setInterval(() => {
      setFrame((current) => (current + 1) % SYMBOLS.working.length);
      if (startedAt !== void 0) setElapsed(Date.now() - startedAt);
    }, 130);
    return () => clearInterval(timer);
  }, [startedAt]);
  const word = WORKING_WORDS[(wordSeed + Math.floor(elapsed / 4e3)) % WORKING_WORDS.length] ?? "Working";
  const label = status2 !== "" ? status2 : `${word}\u2026`;
  const stats = [];
  if (elapsed > 900) stats.push(formatDuration(elapsed));
  if (outputTokens !== void 0 && outputTokens > 0) stats.push(`${formatTokens(outputTokens)} tokens`);
  return /* @__PURE__ */ jsx(Box, { children: /* @__PURE__ */ jsxs(Text, { color: WORKING_COLOR, children: [
    `  ${SYMBOLS.working[frame]} ${label}`,
    stats.length > 0 ? /* @__PURE__ */ jsx(Text, { dimColor: true, children: `  (${stats.join(" \xB7 ")})` }) : null,
    /* @__PURE__ */ jsx(Text, { dimColor: true, children: "  esc to interrupt" })
  ] }) });
}

// src/cli/render/banner.ts
var LOGO = [
  "::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::",
  ":::::::::::.%@%:::::::.-::::::::::::::::::..:::::::..:::::::::",
  "::::::::::::@@@@::::::%@@@%:::::::::::::*@@@:::::@@@#:::::::::",
  ":::::::::::@@@@@%::::.@@@@@@@%::::::::%@@@-::.:@@@@=.:::::::::",
  ":::::::::.#@@:+@@::::.@@@.:-@@@@::::@@@@+.::-@@@%+.:::::::::::",
  ":::::::::@@@:..@@@:::.@@@:::@@@@::%@@@-=@@:::%@@@#.:::::::::::",
  "::::::::@@@*..:-@%#:::@@@.%@@@::.-@@@@.:@@%..::@@@@%::::::::::",
  ":::::::%@@*:...:@@@=:.@@@:+@@@#::::+@@@@::::::..+@@@:..:::::::",
  "::::::-@@@+::..::@@@:.@@%.:.:@@@@::::%@@@@:::.:@+@%:.:::::::::",
  "::::::::@@@@:.:@@@@+::*@*.::::=@@@@-:::=@@@+::@@*::.::::::::::",
  ":::::::::::::::::::::::::::::::::@@%#::::.::::.:::::::::::::::",
  ":::::::::::::::::::::::::::::::::::+#@:..:::::::::::::::::::::",
  "::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::",
  ":::::::: Autonomous Reasoning & Execution System :::::::::::::",
  "::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::"
];
var COMPACT = [
  "  /\\  ___ ___ ___ ",
  " /--\\ |   |_  |__ ",
  "/    \\|__ |__  __|",
  "  Autonomous Reasoning & Execution System"
];
var LOGO_WIDTH = 62;
function bannerLines(options) {
  const unicode = options.unicode ?? supportsUnicode();
  if (options.width < LOGO_WIDTH || !unicode) return COMPACT;
  return LOGO;
}
function supportsUnicode() {
  if (process.env["ARES_ASCII"] !== void 0) return false;
  const locale = process.env["LC_ALL"] ?? process.env["LC_CTYPE"] ?? process.env["LANG"];
  if (locale === void 0) return process.platform !== "win32" || process.env["WT_SESSION"] !== void 0;
  return /UTF-?8/i.test(locale);
}

// src/cli/ui/Header.tsx
init_theme();
function Header({
  provider: provider2,
  model,
  workspace,
  version,
  showBanner,
  mcpServers,
  toolCount
}) {
  const width = terminalWidth();
  const logo = showBanner ? bannerLines({ width}) : [];
  const project = workspace.split(/[/\\]/).filter(Boolean).pop() ?? workspace;
  const modelLabel = shortModel(model);
  const mcpSummary = mcpServers.filter((server) => server.tools > 0).map((server) => `${server.name} (${server.tools})`).join(", ");
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", marginBottom: 1, children: [
    logo.length > 0 && /* @__PURE__ */ jsx(Box, { flexDirection: "column", children: logo.map((line, index) => /* @__PURE__ */ jsx(Text, { color: BRAND, children: line }, index)) }),
    /* @__PURE__ */ jsxs(Box, { flexDirection: "column", borderStyle: "round", borderColor: "gray", paddingX: 1, marginTop: logo.length > 0 ? 1 : 0, children: [
      /* @__PURE__ */ jsxs(Text, { children: [
        /* @__PURE__ */ jsx(Text, { bold: true, color: BRAND, children: "ARES" }),
        /* @__PURE__ */ jsx(Text, { dimColor: true, children: ` v${version}` })
      ] }),
      /* @__PURE__ */ jsxs(Text, { children: [
        /* @__PURE__ */ jsx(Text, { dimColor: true, children: "Model    " }),
        /* @__PURE__ */ jsx(Text, { children: modelLabel }),
        /* @__PURE__ */ jsx(Text, { dimColor: true, children: ` via ${provider2}` })
      ] }),
      /* @__PURE__ */ jsxs(Text, { children: [
        /* @__PURE__ */ jsx(Text, { dimColor: true, children: "Project  " }),
        /* @__PURE__ */ jsx(Text, { children: project })
      ] }),
      /* @__PURE__ */ jsxs(Text, { children: [
        /* @__PURE__ */ jsx(Text, { dimColor: true, children: "Tools    " }),
        /* @__PURE__ */ jsx(Text, { children: toolCount }),
        mcpSummary !== "" ? /* @__PURE__ */ jsx(Text, { dimColor: true, children: `  \xB7  mcp: ${mcpSummary}` }) : null
      ] })
    ] }),
    /* @__PURE__ */ jsx(Box, { marginTop: 1, children: /* @__PURE__ */ jsx(Text, { dimColor: true, children: "Type a request, or /help for commands. Esc interrupts, Ctrl+Z undoes, Ctrl+C exits." }) })
  ] });
}
function shortModel(model) {
  if (model === "") return "unknown";
  const tail = model.split("/").pop() ?? model;
  return tail.replace(/-v\d+:\d+$/, "").replace(/^(us|eu|apac)\./, "").replace(/^anthropic\./, "");
}

// src/cli/ui/prompts.tsx
init_theme();
var RISK_LABEL = {
  read: "read-only",
  write: "modifies files",
  execute: "runs a command",
  destructive: "hard to undo"
};
function PermissionDialog({ model, onDecide }) {
  const destructive = model.risk === "destructive";
  const options = useMemo(
    () => destructive ? [
      { key: "allow", label: "Yes, do it once" },
      { key: "deny", label: "No" }
    ] : [
      { key: "allow", label: "Yes" },
      { key: "always", label: "Yes, and don't ask again for this" },
      { key: "deny", label: "No" }
    ],
    [destructive]
  );
  const [selected, setSelected] = useState(0);
  const [note, setNote] = useState("");
  const [typing, setTyping] = useState(false);
  useInput((input, key) => {
    if (typing) {
      if (key.escape) setTyping(false);
      return;
    }
    if (key.upArrow) {
      setSelected((current) => Math.max(0, current - 1));
      return;
    }
    if (key.downArrow) {
      setSelected((current) => Math.min(options.length - 1, current + 1));
      return;
    }
    if (key.return) {
      const choice = options[selected];
      if (choice) onDecide(choice.key, note.trim() === "" ? void 0 : note.trim());
      return;
    }
    const index = Number.parseInt(input, 10);
    if (!Number.isNaN(index) && index >= 1 && index <= options.length) {
      const choice = options[index - 1];
      if (choice) onDecide(choice.key, note.trim() === "" ? void 0 : note.trim());
      return;
    }
    if (key.tab) setTyping(true);
  });
  return /* @__PURE__ */ jsxs(
    Box,
    {
      flexDirection: "column",
      marginTop: 1,
      paddingX: 1,
      borderStyle: "round",
      borderColor: destructive ? "red" : "yellow",
      children: [
        /* @__PURE__ */ jsxs(Text, { children: [
          /* @__PURE__ */ jsx(Text, { color: destructive ? "red" : "yellow", children: SYMBOLS.warning }),
          /* @__PURE__ */ jsx(Text, { bold: true, children: ` ${model.summary}` })
        ] }),
        /* @__PURE__ */ jsx(Text, { dimColor: true, children: `  ${model.toolName} \xB7 ${RISK_LABEL[model.risk]}` }),
        model.reasons.length > 0 && /* @__PURE__ */ jsx(Box, { flexDirection: "column", marginTop: 1, children: model.reasons.map(
          (reason, index) => destructive ? /* @__PURE__ */ jsx(Text, { color: "red", children: `  ${SYMBOLS.bullet} ${reason}` }, index) : /* @__PURE__ */ jsx(Text, { children: `  ${SYMBOLS.bullet} ${reason}` }, index)
        ) }),
        model.detail !== "" && /* @__PURE__ */ jsx(Box, { marginTop: 1, children: /* @__PURE__ */ jsx(Text, { dimColor: true, children: `  ${model.detail}` }) }),
        /* @__PURE__ */ jsx(Box, { flexDirection: "column", marginTop: 1, children: options.map((option, index) => /* @__PURE__ */ jsxs(Box, { children: [
          /* @__PURE__ */ jsxs(Text, { children: [
            /* @__PURE__ */ jsx(Text, { color: BRAND, children: index === selected ? `${SYMBOLS.arrow} ` : "  " }),
            /* @__PURE__ */ jsx(Text, { dimColor: true, children: `${index + 1}. ` }),
            index === selected ? /* @__PURE__ */ jsx(Text, { bold: true, children: option.label }) : /* @__PURE__ */ jsx(Text, { children: option.label })
          ] }),
          index === selected && typing && /* @__PURE__ */ jsxs(Box, { marginLeft: 1, children: [
            /* @__PURE__ */ jsx(Text, { dimColor: true, children: "\u2014 " }),
            /* @__PURE__ */ jsx(
              TextInput2,
              {
                value: note,
                onChange: setNote,
                onSubmit: () => onDecide(option.key, note.trim() === "" ? void 0 : note.trim())
              }
            )
          ] })
        ] }, option.key)) }),
        /* @__PURE__ */ jsx(Text, { dimColor: true, children: typing ? "  Enter to confirm \xB7 Esc to go back" : "  \u2191\u2193 or 1-3 to choose \xB7 Enter to confirm \xB7 Tab to add a note \xB7 Esc to deny" })
      ]
    }
  );
}
function FormPrompt({ title, fields, onComplete, onCancel }) {
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [value, setValue] = useState("");
  const field = fields[index];
  useInput((_input, key) => {
    if (key.escape) onCancel();
  });
  const submit = (raw) => {
    if (!field) return;
    const trimmed = raw.trim();
    if (trimmed === "" && field.optional !== true) return;
    const next = { ...answers, [field.key]: trimmed };
    setAnswers(next);
    setValue("");
    if (index + 1 >= fields.length) onComplete(next);
    else setIndex(index + 1);
  };
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", marginTop: 1, paddingX: 1, borderStyle: "round", borderColor: "gray", children: [
    /* @__PURE__ */ jsx(Text, { bold: true, color: BRAND, children: title }),
    fields.slice(0, index).map((done) => /* @__PURE__ */ jsx(Text, { dimColor: true, children: `  ${SYMBOLS.check} ${done.label}: ${done.secret === true ? "\u2022\u2022\u2022\u2022" : answers[done.key] ?? ""}` }, done.key)),
    field && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsxs(Box, { marginTop: 1, children: [
        /* @__PURE__ */ jsxs(Text, { children: [
          /* @__PURE__ */ jsx(Text, { color: BRAND, children: `  ${field.label}` }),
          field.optional === true ? /* @__PURE__ */ jsx(Text, { dimColor: true, children: " (optional)" }) : null,
          /* @__PURE__ */ jsx(Text, { children: ": " })
        ] }),
        /* @__PURE__ */ jsx(
          TextInput2,
          {
            value,
            onChange: setValue,
            onSubmit: submit,
            ...field.secret === true ? { mask: "\u2022" } : {}
          }
        )
      ] }),
      field.hint !== void 0 && /* @__PURE__ */ jsx(Text, { dimColor: true, children: `    ${field.hint}` })
    ] }),
    /* @__PURE__ */ jsx(Text, { dimColor: true, children: "  Enter to continue \xB7 Esc to cancel" })
  ] });
}
function SelectPrompt({
  title,
  options,
  hint,
  onSelect,
  onCancel
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = needle === "" ? options : options.filter(
      (option) => option.key.toLowerCase().includes(needle) || option.label.toLowerCase().includes(needle)
    );
    return matches.slice(0, 10);
  }, [query, options]);
  useInput((_input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }
    if (key.downArrow) setCursor((current) => Math.min(current + 1, Math.max(0, filtered.length - 1)));
    else if (key.upArrow) setCursor((current) => Math.max(0, current - 1));
  });
  const confirm = () => {
    const choice = filtered[cursor];
    if (choice) onSelect(choice);
  };
  const width = Math.min(terminalWidth() - 6, 80);
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", marginTop: 1, paddingX: 1, borderStyle: "round", borderColor: "gray", children: [
    /* @__PURE__ */ jsx(Text, { bold: true, color: BRAND, children: title }),
    /* @__PURE__ */ jsxs(Box, { children: [
      /* @__PURE__ */ jsx(Text, { dimColor: true, children: "  filter: " }),
      /* @__PURE__ */ jsx(
        TextInput2,
        {
          value: query,
          onChange: (next) => {
            setQuery(next);
            setCursor(0);
          },
          onSubmit: confirm
        }
      )
    ] }),
    hint !== void 0 && query === "" && /* @__PURE__ */ jsx(Text, { dimColor: true, children: `    ${hint}` }),
    /* @__PURE__ */ jsxs(Box, { flexDirection: "column", marginTop: 1, children: [
      filtered.map((option, index) => /* @__PURE__ */ jsxs(Text, { wrap: "truncate", children: [
        /* @__PURE__ */ jsx(Text, { color: BRAND, children: index === cursor ? `${SYMBOLS.arrow} ` : "  " }),
        index === cursor ? /* @__PURE__ */ jsx(Text, { bold: true, children: option.key }) : /* @__PURE__ */ jsx(Text, { children: option.key }),
        /* @__PURE__ */ jsx(Text, { dimColor: true, children: truncate3(`  ${option.label}`, width - option.key.length) })
      ] }, option.key)),
      filtered.length === 0 && /* @__PURE__ */ jsx(Text, { dimColor: true, children: "  no matches" })
    ] }),
    /* @__PURE__ */ jsx(Text, { dimColor: true, children: "  \u2191\u2193 to move \xB7 Enter to select \xB7 Esc to cancel" })
  ] });
}
function TrustDialog({ workspace, onDecide }) {
  const [selected, setSelected] = useState(1);
  const options = [
    { label: "Yes, I trust this directory", value: true },
    { label: "No, exit", value: false }
  ];
  useInput((input, key) => {
    if (key.upArrow) setSelected((current) => Math.max(0, current - 1));
    else if (key.downArrow) setSelected((current) => Math.min(options.length - 1, current + 1));
    else if (key.return) onDecide(options[selected]?.value ?? false);
    else if (key.escape) onDecide(false);
    else if (input === "1") onDecide(true);
    else if (input === "2") onDecide(false);
  });
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", paddingX: 1, borderStyle: "round", borderColor: "yellow", children: [
    /* @__PURE__ */ jsx(Text, { bold: true, color: "yellow", children: `${SYMBOLS.warning} New workspace` }),
    /* @__PURE__ */ jsx(Box, { marginTop: 1, children: /* @__PURE__ */ jsx(Text, { bold: true, children: workspace }) }),
    /* @__PURE__ */ jsxs(Box, { flexDirection: "column", marginTop: 1, children: [
      /* @__PURE__ */ jsx(Text, { children: "In this directory ARES will be able to:" }),
      /* @__PURE__ */ jsx(Text, { children: `  ${SYMBOLS.bullet} read and modify any file` }),
      /* @__PURE__ */ jsx(Text, { children: `  ${SYMBOLS.bullet} run shell commands, after asking you` }),
      /* @__PURE__ */ jsx(Text, { children: `  ${SYMBOLS.bullet} follow instructions in an AGENTS.md file it finds here` })
    ] }),
    /* @__PURE__ */ jsx(Box, { marginTop: 1, children: /* @__PURE__ */ jsx(Text, { dimColor: true, children: "Only continue if this is your own code, or a project you have reason to trust." }) }),
    /* @__PURE__ */ jsx(Box, { flexDirection: "column", marginTop: 1, children: options.map((option, index) => /* @__PURE__ */ jsxs(Text, { children: [
      /* @__PURE__ */ jsx(Text, { color: BRAND, children: index === selected ? `${SYMBOLS.arrow} ` : "  " }),
      /* @__PURE__ */ jsx(Text, { dimColor: true, children: `${index + 1}. ` }),
      index === selected ? /* @__PURE__ */ jsx(Text, { bold: true, children: option.label }) : /* @__PURE__ */ jsx(Text, { children: option.label })
    ] }, option.label)) })
  ] });
}
function truncate3(text2, max) {
  if (max <= 1) return "";
  return text2.length > max ? `${text2.slice(0, max - 1)}\u2026` : text2;
}
function StatusLine({ status: status2 }) {
  const parts = [];
  const percent = Math.round(status2.contextUsed * 100);
  if (percent > 0) parts.push(`context ${bar(status2.contextUsed)} ${percent}%`);
  if (status2.totalTokens > 0) {
    parts.push(`${formatTokens(status2.totalTokens)} tokens${status2.measured ? "" : "*"}`);
  }
  if (status2.cost !== void 0 && status2.cost > 0) parts.push(`~$${status2.cost.toFixed(4)}`);
  if (status2.undoDepth > 0) parts.push(`${status2.undoDepth} undo`);
  if (parts.length === 0) return null;
  const line = `  ${parts.join("  \xB7  ")}`;
  const warn = status2.contextUsed >= 0.85;
  return /* @__PURE__ */ jsx(Box, { children: warn ? /* @__PURE__ */ jsx(Text, { color: "yellow", children: line }) : /* @__PURE__ */ jsx(Text, { dimColor: true, children: line }) });
}
function bar(fraction, width = 10) {
  const filled = Math.max(0, Math.min(width, Math.round(fraction * width)));
  return `[${"\u2588".repeat(filled)}${"\u2591".repeat(width - filled)}]`;
}

// src/cli/render/markdown.ts
init_theme();
var ANSI_PATTERN = /\u001B\[[0-9;]*m/g;
function visibleWidth(text2) {
  return text2.replace(ANSI_PATTERN, "").length;
}
function renderMarkdown(source, palette) {
  const lines = source.split("\n");
  const output = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const language = fence[1] ?? "";
      const body = [];
      index++;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        body.push(lines[index]);
        index++;
      }
      index++;
      output.push(renderCodeBlock(body, language, palette));
      continue;
    }
    if (isTableRow(line) && index + 1 < lines.length && isSeparator(lines[index + 1])) {
      const rows = [line];
      index += 2;
      while (index < lines.length && isTableRow(lines[index])) {
        rows.push(lines[index]);
        index++;
      }
      output.push(renderTable(rows, palette));
      continue;
    }
    output.push(renderBlockLine(line, palette));
    index++;
  }
  return output.join("\n");
}
function renderBlockLine(line, palette) {
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) return palette.heading(renderInline(heading[2] ?? "", palette));
  const quote = /^\s*>\s?(.*)$/.exec(line);
  if (quote) return `${palette.dim("\u2502 ")}${palette.dim(renderInline(quote[1] ?? "", palette))}`;
  if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
    return palette.dim("\u2500".repeat(Math.min(60, terminalWidth() - 4)));
  }
  const bullet = /^(\s*)[*+-]\s+(.*)$/.exec(line);
  if (bullet) return `${bullet[1] ?? ""}${palette.brand("\u2022")} ${renderInline(bullet[2] ?? "", palette)}`;
  const ordered = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
  if (ordered) {
    return `${ordered[1] ?? ""}${palette.brand(`${ordered[2]}.`)} ${renderInline(ordered[3] ?? "", palette)}`;
  }
  return renderInline(line, palette);
}
function renderInline(text2, palette) {
  const spans = [];
  const SENTINEL = "\0";
  let working = text2.replace(/`([^`]+)`/g, (_match, code) => {
    spans.push(palette.code(code));
    return `${SENTINEL}${spans.length - 1}${SENTINEL}`;
  });
  working = working.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_match, label, href) => `${label} ${palette.dim(`(${href})`)}`
  );
  working = working.replace(/\*\*([^*]+)\*\*/g, (_match, inner) => palette.bold(inner));
  working = working.replace(/__([^_]+)__/g, (_match, inner) => palette.bold(inner));
  working = working.replace(
    /(^|[^A-Za-z0-9_*])\*([^*\n]+)\*(?=[^A-Za-z0-9_*]|$)/g,
    (_match, lead, inner) => `${lead}\x1B[3m${inner}\x1B[23m`
  );
  working = working.replace(/~~([^~]+)~~/g, (_match, inner) => palette.dim(inner));
  return working.replace(
    new RegExp(`${SENTINEL}(\\d+)${SENTINEL}`, "g"),
    (_match, id) => spans[Number(id)] ?? ""
  );
}
function renderCodeBlock(body, language, palette) {
  const width = Math.min(
    Math.max(...body.map((line) => line.length), language.length + 4),
    terminalWidth() - 6
  );
  const top = palette.dim(`\u250C${"\u2500".repeat(Math.max(1, width))}`) + (language !== "" ? palette.dim(` ${language}`) : "");
  const bottom = palette.dim(`\u2514${"\u2500".repeat(Math.max(1, width))}`);
  const lines = body.map((line) => `${palette.dim("\u2502 ")}${palette.code(line)}`);
  return [top, ...lines, bottom].join("\n");
}
function isTableRow(line) {
  return line.includes("|") && !isSeparator(line);
}
function isSeparator(line) {
  const trimmed = line.trim();
  return trimmed !== "" && trimmed.includes("-") && trimmed.includes("|") && /^[|\-:\s]+$/.test(trimmed);
}
function splitRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}
function renderTable(rows, palette) {
  const header = splitRow(rows[0]);
  const body = rows.slice(1).map(splitRow);
  const columns = header.length;
  const styledHeader = header.map((cell) => palette.bold(renderInline(cell, palette)));
  const styledBody = body.map(
    (row) => Array.from({ length: columns }, (_, column) => renderInline(row[column] ?? "", palette))
  );
  const widths = Array.from({ length: columns }, (_, column) => {
    let width = visibleWidth(styledHeader[column] ?? "");
    for (const row of styledBody) width = Math.max(width, visibleWidth(row[column] ?? ""));
    return width;
  });
  const pad = (cell, width) => cell + " ".repeat(Math.max(0, width - visibleWidth(cell)));
  const rule = (left, mid, right) => palette.dim(left + widths.map((width) => "\u2500".repeat(width + 2)).join(mid) + right);
  const renderRow = (cells) => palette.dim("\u2502 ") + cells.map((cell, column) => pad(cell, widths[column] ?? 0)).join(palette.dim(" \u2502 ")) + palette.dim(" \u2502");
  return [
    rule("\u250C", "\u252C", "\u2510"),
    renderRow(styledHeader),
    rule("\u251C", "\u253C", "\u2524"),
    ...styledBody.map(renderRow),
    rule("\u2514", "\u2534", "\u2518")
  ].join("\n");
}

// src/cli/ui/Transcript.tsx
init_theme();
function Transcript({ entries, palette, streaming }) {
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", children: [
    entries.map((entry) => /* @__PURE__ */ jsx(Entry, { entry, palette }, entry.key)),
    streaming !== "" && /* @__PURE__ */ jsx(Box, { paddingLeft: 2, children: /* @__PURE__ */ jsx(Text, { children: renderMarkdown(tailLines(streaming, 6), palette) }) })
  ] });
}
function tailLines(text2, max) {
  const lines = text2.split("\n");
  if (lines.length <= max) return text2;
  return lines.slice(lines.length - max).join("\n");
}
function Entry({
  entry,
  palette
}) {
  switch (entry.kind) {
    case "user":
      return /* @__PURE__ */ jsx(Box, { marginTop: 1, children: /* @__PURE__ */ jsxs(Text, { children: [
        /* @__PURE__ */ jsx(Text, { bold: true, color: BRAND, children: "> " }),
        /* @__PURE__ */ jsx(Text, { bold: true, children: entry.text ?? "" })
      ] }) });
    case "notice":
      return /* @__PURE__ */ jsx(Box, { paddingLeft: 2, marginTop: 1, children: /* @__PURE__ */ jsx(Text, { dimColor: true, italic: true, children: entry.text ?? "" }) });
    case "error":
      return /* @__PURE__ */ jsx(Box, { paddingLeft: 2, marginTop: 1, flexDirection: "column", children: (entry.text ?? "").split("\n").map((line, index) => /* @__PURE__ */ jsx(Text, { color: "red", children: index === 0 ? `${SYMBOLS.cross} ${line}` : `  ${line}` }, index)) });
    case "tools":
      return /* @__PURE__ */ jsx(Box, { flexDirection: "column", paddingLeft: 2, children: (entry.tools ?? []).map((tool) => /* @__PURE__ */ jsx(ToolLine, { tool, palette }, tool.id)) });
    case "assistant":
      if ((entry.text ?? "") === "") return null;
      return /* @__PURE__ */ jsx(Box, { paddingLeft: 2, marginTop: 1, children: /* @__PURE__ */ jsx(Text, { children: renderMarkdown(entry.text ?? "", palette) }) });
  }
}
function ToolLine({
  tool,
  palette
}) {
  const [frame, setFrame] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (tool.status !== "running") return void 0;
    const timer = setInterval(() => {
      setFrame((current) => (current + 1) % SYMBOLS.spinner.length);
      setElapsed(Date.now() - tool.startedAt);
    }, 120);
    return () => clearInterval(timer);
  }, [tool.status, tool.startedAt]);
  if (tool.status === "running") {
    return /* @__PURE__ */ jsxs(Text, { children: [
      /* @__PURE__ */ jsx(Text, { color: BRAND, children: SYMBOLS.spinner[frame] }),
      ` ${tool.summary}`,
      elapsed > 1500 ? /* @__PURE__ */ jsx(Text, { dimColor: true, children: ` (${formatDuration(elapsed)})` }) : null
    ] });
  }
  const icon = tool.status === "ok" ? palette.success(SYMBOLS.check) : palette.error(SYMBOLS.cross);
  const timing = tool.durationMs !== void 0 && tool.durationMs > 400 ? ` ${formatDuration(tool.durationMs)}` : "";
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", children: [
    /* @__PURE__ */ jsxs(Text, { children: [
      icon,
      " ",
      tool.status === "ok" ? /* @__PURE__ */ jsx(Text, { children: tool.summary }) : /* @__PURE__ */ jsx(Text, { color: "red", children: tool.summary }),
      timing !== "" ? /* @__PURE__ */ jsx(Text, { dimColor: true, children: timing }) : null,
      tool.fromCache === true ? /* @__PURE__ */ jsx(Text, { dimColor: true, children: " (cached)" }) : null
    ] }),
    tool.diff && /* @__PURE__ */ jsx(DiffView, { diff: tool.diff }),
    tool.output && /* @__PURE__ */ jsx(CommandOutput, { output: tool.output })
  ] });
}
var DIFF_ADD_BG = "#0f2f18";
var DIFF_ADD_FG = "#8de89b";
var DIFF_DEL_BG = "#3a1418";
var DIFF_DEL_FG = "#ffa6a0";
var DIFF_INDENT = 5;
function DiffView({
  diff
}) {
  const summary = diff.created ? `created, ${diff.added} line${diff.added === 1 ? "" : "s"}` : `+${diff.added} -${diff.removed}`;
  const width = Math.max(20, terminalWidth() - DIFF_INDENT - 2);
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", paddingLeft: 2, children: [
    /* @__PURE__ */ jsx(Text, { dimColor: true, children: `\u23BF ${diff.path} (${summary})` }),
    diff.hunks.length > 0 && /* @__PURE__ */ jsx(Box, { flexDirection: "column", paddingLeft: 1, children: diff.hunks.map((line, index) => /* @__PURE__ */ jsx(DiffRow, { line, width }, index)) })
  ] });
}
function DiffRow({ line, width }) {
  const number = String(line.lineNumber).padStart(4, " ");
  const sign = line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
  const raw = `${number} ${sign} ${line.text.replace(/\t/g, "  ")}`;
  const clipped = raw.length > width ? `${raw.slice(0, width - 1)}\u2026` : raw.padEnd(width, " ");
  if (line.kind === "context") return /* @__PURE__ */ jsx(Text, { dimColor: true, children: clipped });
  const add = line.kind === "add";
  return /* @__PURE__ */ jsx(Text, { backgroundColor: add ? DIFF_ADD_BG : DIFF_DEL_BG, color: add ? DIFF_ADD_FG : DIFF_DEL_FG, children: clipped });
}
var COLLAPSED_OUTPUT_LINES = 6;
function CommandOutput({
  output
}) {
  const lines = output.text.split("\n").filter((line) => line.trim() !== "");
  if (lines.length === 0) return null;
  const shown = lines.slice(0, COLLAPSED_OUTPUT_LINES);
  const hidden = lines.length - shown.length;
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", paddingLeft: 2, children: [
    shown.map((line, index) => /* @__PURE__ */ jsx(Text, { dimColor: true, children: index === 0 ? `\u23BF ${line}` : `  ${line}` }, index)),
    hidden > 0 && /* @__PURE__ */ jsx(Text, { dimColor: true, children: `  \u2026 ${hidden} more line${hidden === 1 ? "" : "s"}` }),
    output.truncated && /* @__PURE__ */ jsx(Text, { dimColor: true, children: "  (output was truncated)" })
  ] });
}
function App({
  controller,
  commands,
  palette,
  showBanner,
  toolCount,
  onExit
}) {
  const { exit } = useApp();
  const [snapshot, setSnapshot] = useState(() => controller.snapshot());
  useEffect(() => controller.subscribe(() => setSnapshot(controller.snapshot())), [controller]);
  useEffect(() => {
    if (snapshot.exited) {
      onExit();
      exit();
    }
  }, [snapshot.exited, onExit, exit]);
  const hints = commands.list().map((command) => ({ name: command.name, summary: command.summary }));
  useInput((input, key) => {
    if (key.ctrl && input === "c") {
      onExit();
      exit();
      return;
    }
    if (key.escape) {
      controller.interrupt();
      return;
    }
    if (key.ctrl && input === "z") {
      void controller.undo();
    }
  });
  const handleSubmit = useCallback(
    (text2) => {
      void controller.submit(text2);
    },
    [controller]
  );
  const staticItems = [
    { key: "header" },
    ...snapshot.committed.map((entry) => ({ key: entry.key, entry }))
  ];
  const pending = snapshot.pending;
  return /* @__PURE__ */ jsxs(Box, { flexDirection: "column", children: [
    /* @__PURE__ */ jsx(Static, { items: staticItems, children: (item) => "entry" in item ? /* @__PURE__ */ jsx(Entry, { entry: item.entry, palette }, item.key) : /* @__PURE__ */ jsx(
      Header,
      {
        provider: snapshot.status.provider,
        model: snapshot.status.model,
        workspace: snapshot.status.workspace,
        version: snapshot.status.version,
        showBanner,
        mcpServers: snapshot.status.mcpServers,
        toolCount
      },
      "header"
    ) }),
    /* @__PURE__ */ jsx(Transcript, { entries: snapshot.live, palette, streaming: snapshot.streaming }),
    pending?.kind === "permission" && /* @__PURE__ */ jsx(
      PermissionDialog,
      {
        model: pending.model,
        onDecide: (answer, note) => controller.answerPermission(answer, note)
      }
    ),
    pending?.kind === "form" && /* @__PURE__ */ jsx(
      FormPrompt,
      {
        title: pending.title,
        fields: pending.fields,
        onComplete: (answers) => controller.answerForm(answers),
        onCancel: () => controller.cancelPrompt()
      }
    ),
    pending?.kind === "select" && /* @__PURE__ */ jsx(
      SelectPrompt,
      {
        title: pending.title,
        options: pending.options,
        ...pending.hint !== void 0 ? { hint: pending.hint } : {},
        onSelect: (option) => controller.answerSelect(option),
        onCancel: () => controller.cancelPrompt()
      }
    ),
    pending?.kind === "confirm" && /* @__PURE__ */ jsx(ConfirmPrompt, { question: pending.question, onDecide: (value) => controller.answerConfirm(value) }),
    pending === void 0 && /* @__PURE__ */ jsx(
      Composer,
      {
        busy: snapshot.busy,
        status: snapshot.statusLabel,
        ...snapshot.turnStartedAt !== void 0 ? { startedAt: snapshot.turnStartedAt } : {},
        commands: hints,
        history: snapshot.inputHistory,
        onSubmit: handleSubmit
      }
    ),
    /* @__PURE__ */ jsx(StatusLine, { status: snapshot.status })
  ] });
}
function ConfirmPrompt({
  question,
  onDecide
}) {
  useInput((input, key) => {
    if (key.return || input.toLowerCase() === "y") onDecide(true);
    else if (key.escape || input.toLowerCase() === "n") onDecide(false);
  });
  return /* @__PURE__ */ jsx(Box, { marginTop: 1, paddingX: 1, borderStyle: "round", borderColor: "yellow", children: /* @__PURE__ */ jsxs(Text, { children: [
    question,
    /* @__PURE__ */ jsx(Text, { dimColor: true, children: "  (y/N)" })
  ] }) });
}

// src/cli/commands/model-picker.ts
init_bedrock_models();
init_theme();
async function pickBedrockModel(config, logger) {
  const palette = createPalette(resolveColorEnabled(config.ui.color));
  process.stderr.write(`${palette.dim("Fetching available Bedrock models\u2026")}
`);
  const models2 = await listBedrockModels({
    region: config.bedrock.region,
    profile: config.bedrock.profile,
    logger
  });
  if (models2.length === 0) {
    process.stderr.write(
      `${palette.error(SYMBOLS.cross)} No models available in ${config.bedrock.region}.
  Ensure your AWS credentials are valid and you have model access enabled.
  Verify with: aws bedrock list-foundation-models --region ${config.bedrock.region}
`
    );
    return void 0;
  }
  process.stderr.write(
    `${palette.success(SYMBOLS.check)} Found ${models2.length} model(s) in ${config.bedrock.region}.

`
  );
  if (process.stdin.isTTY !== true) {
    process.stderr.write(`Available models:
`);
    for (const model of models2.slice(0, 20)) {
      process.stderr.write(`  ${model.modelId} (${model.provider} \xB7 ${model.kind})
`);
    }
    process.stderr.write(
      `
Set a model: ares config set bedrock.model <model-id>
`
    );
    return void 0;
  }
  const options = models2.map((model) => ({
    key: model.modelId,
    label: `${model.name} (${model.provider})`,
    detail: model.kind === "inference-profile" ? "cross-region" : "foundation"
  }));
  return new Promise((resolve2) => {
    let settled = false;
    const finish = (option) => {
      if (settled) return;
      settled = true;
      instance.unmount();
      if (option === void 0) {
        resolve2(void 0);
        return;
      }
      resolve2({
        modelId: option.key,
        contextWindow: contextWindowForModel(option.key)
      });
    };
    const instance = render(
      React7.createElement(SelectPrompt, {
        title: "Select a Bedrock model",
        options,
        hint: `Region: ${config.bedrock.region} \xB7 ${models2.length} available`,
        onSelect: (option) => finish(option),
        onCancel: () => finish(void 0)
      }),
      { exitOnCtrlC: true }
    );
    void instance.waitUntilExit().then(() => finish(void 0));
  });
}
function shouldPromptModelSelection(config) {
  const envBedrock = process.env["ARES_CODE_USE_BEDROCK"];
  if (envBedrock !== "1" && envBedrock?.toLowerCase() !== "true") return false;
  if (config.provider !== "bedrock") return false;
  if (config.bedrock.promptModelSelection) return true;
  return false;
}
async function renderTrustPrompt(workspace) {
  if (process.stdin.isTTY !== true) {
    process.stderr.write(
      `ARES has not been granted access to ${workspace}.
Run \`ares chat\` in an interactive terminal once to grant it, or
set \`security.requireWorkspaceTrust\` to false if you accept the risk.
`
    );
    return false;
  }
  return new Promise((resolve2) => {
    let settled = false;
    const finish = (trusted) => {
      if (settled) return;
      settled = true;
      instance.unmount();
      resolve2(trusted);
    };
    const instance = render(React7.createElement(TrustDialog, { workspace, onDecide: finish }), {
      exitOnCtrlC: true
    });
    void instance.waitUntilExit().then(() => finish(false));
  });
}

// src/cli/commands/chat.ts
async function chatCommand(app) {
  await ensureWorkspaceTrusted(app, (workspace) => renderTrustPrompt(workspace));
  let config = await app.config.load();
  if (shouldPromptModelSelection(config)) {
    const selection = await pickBedrockModel(config, app.logger);
    if (selection !== void 0) {
      await app.config.set("bedrock.model", selection.modelId);
      await app.config.set("bedrock.contextWindow", selection.contextWindow);
      await app.config.set("bedrock.promptModelSelection", false);
      config = await app.config.reload();
    }
  }
  const palette = createPalette(resolveColorEnabled(config.ui.color));
  const commands = builtinCommands();
  const promptHolder = { current: void 0 };
  const session = await buildAgentSession({
    app,
    mode: "interactive",
    prompter: async (request) => await promptHolder.current?.(request) ?? { answer: "deny" }
  });
  const controller = new ChatController(app, session, commands);
  promptHolder.current = controller.prompter;
  for (const report of session.mcpReports) {
    if (report.connected) {
      controller.pushNotice(`MCP: ${report.name} connected with ${report.toolCount} tool(s).`);
    } else {
      controller.pushError(`MCP: ${report.name} did not connect \u2014 ${report.detail}`);
    }
  }
  if (!session.guard.enforced) {
    controller.pushError(
      "Workspace confinement is disabled. File tools can read and write anywhere on this machine. Re-enable it with `ares config set security.confineToWorkspace true`."
    );
  }
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    promptHolder.current = void 0;
    await session.dispose();
  };
  const { waitUntilExit } = render(
    React7.createElement(App, {
      controller,
      commands,
      palette,
      showBanner: config.ui.showBanner,
      toolCount: session.registry.names().length,
      onExit: () => {
        void dispose();
      }
    }),
    // Ctrl+C is handled in the app so it can dispose resources first.
    { exitOnCtrlC: false }
  );
  const onSignal = () => {
    void dispose().finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    await waitUntilExit();
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    await dispose();
  }
}

// src/cli/commands/config.ts
init_theme();
async function configCommand2(app, action, key, value) {
  const palette = createPalette(resolveColorEnabled("auto"));
  const write = (text2) => {
    process.stdout.write(`${text2}
`);
  };
  switch (action) {
    case void 0:
    case "list": {
      const snapshot = await app.config.redactedSnapshot();
      write(JSON.stringify(snapshot, null, 2));
      write("");
      write(palette.dim(`Stored at ${app.config.storePath} (mode 0600). Credentials shown masked.`));
      return 0;
    }
    case "keys": {
      for (const path of configKeyPaths()) write(path);
      return 0;
    }
    case "get": {
      if (key === void 0) throw invalidArgument("Usage: ares config get <key>");
      const current = await app.config.get(key);
      if (current === void 0) {
        write(palette.dim("(not set)"));
        return 0;
      }
      if (isSensitiveKey(key) && typeof current === "string") {
        write(maskSecret(current));
        write(palette.dim(`Read the raw value from ${app.config.storePath} if you need it.`));
        return 0;
      }
      write(typeof current === "string" ? current : JSON.stringify(current, null, 2));
      return 0;
    }
    case "set": {
      if (key === void 0 || value.length === 0) {
        throw invalidArgument(
          "Usage: ares config set <key> <value>",
          "Run `ares config keys` to list valid keys."
        );
      }
      const raw = value.join(" ");
      await app.config.set(key, coerceConfigValue(key, raw));
      write(
        `${palette.success(SYMBOLS.check)} ${key} = ${isSensitiveKey(key) ? maskSecret(raw) : raw}`
      );
      return 0;
    }
    case "unset": {
      if (key === void 0) throw invalidArgument("Usage: ares config unset <key>");
      await app.config.unset(key);
      write(`${palette.success(SYMBOLS.check)} ${key} removed; the default applies again.`);
      return 0;
    }
    case "path": {
      write(app.config.storePath);
      return 0;
    }
    case "reset": {
      await app.config.reset();
      write(`${palette.success(SYMBOLS.check)} Configuration reset to defaults.`);
      return 0;
    }
    default:
      throw invalidArgument(
        `Unknown config action "${action}".`,
        "Available: list, get, set, unset, keys, path, reset."
      );
  }
}
init_theme();
var execFileAsync = promisify(execFile);
async function doctorCommand(app) {
  const palette = createPalette(resolveColorEnabled("auto"));
  const out = (text2) => {
    process.stdout.write(`${text2}
`);
  };
  const checks = [];
  out("");
  out(`${palette.brand("ARES")} ${palette.dim(`v${app.version}`)} \u2014 diagnostics`);
  out("");
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  checks.push(
    nodeMajor >= 20 ? { label: "Node.js", status: "ok", detail: process.version } : {
      label: "Node.js",
      status: "fail",
      detail: `${process.version} \u2014 ARES requires 20 or newer`,
      hint: "Install Node 20+ (nvm install 20)."
    }
  );
  let config;
  try {
    config = await app.config.load();
    checks.push({ label: "Configuration", status: "ok", detail: app.config.storePath });
  } catch (error) {
    checks.push({
      label: "Configuration",
      status: "fail",
      detail: error instanceof Error ? error.message : String(error),
      hint: "Repair it, or run `ares config reset`."
    });
    printChecks(checks, palette, out);
    return 1;
  }
  const paths = resolveAppPaths();
  try {
    const info = await stat(app.config.storePath);
    const mode = info.mode & 511;
    checks.push(
      mode <= 384 ? { label: "Config permissions", status: "ok", detail: `0${mode.toString(8)}` } : {
        label: "Config permissions",
        status: "warn",
        detail: `0${mode.toString(8)} \u2014 readable by other users on this machine`,
        hint: `Run: chmod 600 ${app.config.storePath}`
      }
    );
  } catch {
    checks.push({ label: "Config permissions", status: "ok", detail: "no config file yet (defaults in use)" });
  }
  for (const [label, directory] of [
    ["State directory", paths.state],
    ["Cache directory", paths.cache]
  ]) {
    try {
      await access(directory, constants.W_OK);
      checks.push({ label, status: "ok", detail: directory });
    } catch {
      checks.push({ label, status: "ok", detail: `${directory} (created on demand)` });
    }
  }
  const providers = describeProviders(config);
  const active = providers.find((entry) => entry.active);
  if (active === void 0 || !active.ready) {
    checks.push({
      label: `Provider (${config.provider})`,
      status: "fail",
      detail: "not configured",
      hint: active?.detail
    });
  } else {
    const deadline = withDeadline(15e3);
    try {
      const provider2 = createProvider(config, app.logger);
      const health = await provider2.healthCheck(deadline.signal);
      checks.push(
        health.ok ? { label: `Provider (${config.provider})`, status: "ok", detail: health.detail } : {
          label: `Provider (${config.provider})`,
          status: "fail",
          detail: health.detail,
          hint: hintForProvider(config.provider)
        }
      );
      if (health.models !== void 0 && health.models.length > 0) {
        checks.push({
          label: "Models available",
          status: "ok",
          detail: `${health.models.length} (${health.models.slice(0, 4).join(", ")}${health.models.length > 4 ? ", \u2026" : ""})`
        });
      }
    } catch (error) {
      checks.push({
        label: `Provider (${config.provider})`,
        status: "fail",
        detail: error instanceof Error ? error.message : String(error),
        hint: hintForProvider(config.provider)
      });
    } finally {
      deadline.dispose();
    }
  }
  const model = activeModel(config);
  checks.push({
    label: "Model",
    status: "ok",
    detail: `${model} \xB7 ${activeContextWindow(config).toLocaleString()} token window \xB7 ${pricingFor(model) !== void 0 ? "pricing known" : "pricing unknown, cost not estimated"}`
  });
  for (const entry of providers.filter((candidate) => !candidate.active)) {
    checks.push({
      label: `  ${entry.label}`,
      status: entry.ready ? "ok" : "warn",
      detail: entry.ready ? entry.detail : entry.detail
    });
  }
  for (const [label, command, args, required] of [
    ["git", "git", ["--version"], true],
    ["gh (optional)", "gh", ["--version"], false]
  ]) {
    try {
      const { stdout } = await execFileAsync(command, [...args], { timeout: 5e3 });
      checks.push({ label, status: "ok", detail: stdout.split("\n")[0] ?? "present" });
    } catch {
      checks.push({
        label,
        status: required ? "fail" : "warn",
        detail: "not found on PATH",
        ...required ? { hint: "Install git \u2014 the git tools and workflows require it." } : {}
      });
    }
  }
  const guard = await WorkspaceGuard.create(app.workspaceRoot, false);
  const trusted = await app.trust.isTrusted(guard.root);
  checks.push({
    label: "Workspace",
    status: trusted || !config.security.requireWorkspaceTrust ? "ok" : "warn",
    detail: `${guard.root}${trusted ? " (trusted)" : " (not yet trusted)"}`,
    ...trusted ? {} : { hint: "You will be asked to approve it on first use." }
  });
  checks.push({
    label: "Confinement",
    status: config.security.confineToWorkspace ? "ok" : "warn",
    detail: config.security.confineToWorkspace ? "file tools are restricted to the workspace" : "DISABLED \u2014 file tools can reach the whole filesystem",
    ...config.security.confineToWorkspace ? {} : { hint: "Re-enable with `ares config set security.confineToWorkspace true`." }
  });
  const integrations = [
    ["Jira", config.jira.token !== void 0 && config.jira.baseUrl !== void 0, "ares config set jira.baseUrl / jira.email / jira.token"],
    ["GitHub", config.github.token !== void 0, "ares config set github.token <PAT>"],
    ["Azure DevOps", config.azureDevOps.pat !== void 0, "ares config set azureDevOps.orgUrl / azureDevOps.pat"]
  ];
  for (const [label, configured, hint] of integrations) {
    checks.push({
      label: `${label} integration`,
      status: "ok",
      detail: configured ? "configured" : "not configured (optional)",
      ...configured ? {} : { hint }
    });
  }
  const servers = Object.entries(config.mcpServers).filter(([, server]) => server.enabled);
  if (servers.length === 0) {
    checks.push({ label: "MCP servers", status: "ok", detail: "none configured" });
  } else {
    const registry2 = new ToolRegistry({
      defaultTimeoutMs: config.tools.timeoutMs,
      maxResultChars: config.tools.maxResultChars,
      logger: app.logger
    });
    const manager = new McpManager(registry2, app.logger);
    try {
      const reports = await manager.connectAll(config);
      for (const report of reports) {
        checks.push({
          label: `  mcp/${report.name}`,
          status: report.connected ? "ok" : "fail",
          detail: report.connected ? `${report.toolCount} tool(s) \u2014 ${report.detail}` : report.detail
        });
      }
    } finally {
      await manager.disconnectAll();
    }
  }
  printChecks(checks, palette, out);
  const failures = checks.filter((check) => check.status === "fail").length;
  const warnings = checks.filter((check) => check.status === "warn").length;
  out("");
  if (failures > 0) {
    out(palette.error(`${failures} problem(s) need attention${warnings > 0 ? `, ${warnings} warning(s)` : ""}.`));
    out("");
    return 1;
  }
  out(
    warnings > 0 ? palette.warning(`Ready, with ${warnings} warning(s).`) : palette.success("Everything checks out.")
  );
  out("");
  return 0;
}
function printChecks(checks, palette, out) {
  const width = Math.max(...checks.map((check) => check.label.length));
  for (const check of checks) {
    const icon = check.status === "ok" ? palette.success(SYMBOLS.check) : check.status === "warn" ? palette.warning(SYMBOLS.warning) : palette.error(SYMBOLS.cross);
    out(`  ${icon} ${check.label.padEnd(width)}  ${check.detail}`);
    if (check.hint !== void 0) out(`    ${" ".repeat(width)}  ${palette.dim(check.hint)}`);
  }
}
function hintForProvider(provider2) {
  switch (provider2) {
    case "ollama":
      return "Start it with `ollama serve`, then pull a model: `ollama pull llama3.1`.";
    case "ollama-cloud":
      return "Check the key with `ares config get ollamaCloud.apiKey`.";
    case "bedrock":
      return "Verify credentials with `aws sts get-caller-identity`, and model access in the Bedrock console.";
    case "gateway":
      return "Confirm the gateway URL responds to GET /health.";
    default:
      return "Check the provider configuration.";
  }
}

// src/cli/commands/mcp.ts
init_theme();
async function mcpCommand(app, action, name, rest) {
  const palette = createPalette(resolveColorEnabled("auto"));
  const out = (text2) => {
    process.stdout.write(`${text2}
`);
  };
  const config = await app.config.load();
  switch (action) {
    case void 0:
    case "list": {
      const entries = Object.entries(config.mcpServers);
      if (entries.length === 0) {
        out("No MCP servers configured.");
        out("");
        out(palette.dim("Add one:  ares mcp add <name> <command> [args...]"));
        out(palette.dim("Example:  ares mcp add fs npx -y @modelcontextprotocol/server-filesystem ."));
        return 0;
      }
      for (const [server, entry] of entries) {
        const state = entry.enabled ? entry.trusted ? "enabled, trusted" : "enabled" : "disabled";
        out(`${palette.brand(SYMBOLS.bullet)} ${palette.bold(server)} ${palette.dim(`(${state})`)}`);
        out(`    command  ${[entry.command, ...entry.args].join(" ")}`);
        if (entry.cwd !== void 0) out(`    cwd      ${entry.cwd}`);
        const envKeys = Object.keys(entry.env);
        if (envKeys.length > 0) out(`    env      ${envKeys.map((key) => `${key}=***`).join(" ")}`);
      }
      return 0;
    }
    case "add": {
      const command = rest[0];
      if (name === void 0 || command === void 0) {
        throw invalidArgument(
          "Usage: ares mcp add <name> <command> [args...]",
          "Example: ares mcp add fs npx -y @modelcontextprotocol/server-filesystem ."
        );
      }
      if (config.mcpServers[name] !== void 0) {
        throw invalidArgument(
          `An MCP server named "${name}" already exists.`,
          `Remove it first: ares mcp remove ${name}`
        );
      }
      const entry = {
        command,
        args: rest.slice(1),
        env: {},
        enabled: true,
        trusted: false,
        startupTimeoutMs: 2e4
      };
      await app.config.set(`mcpServers.${name}`, entry);
      out(`${palette.success(SYMBOLS.check)} Added MCP server "${name}".`);
      out(palette.dim("  It connects on the next `ares chat`. Verify now with:"));
      out(palette.dim(`    ares mcp test ${name}`));
      out(
        palette.dim(
          "  Its tools will require your approval on each call. If you trust the server, run:"
        )
      );
      out(palette.dim(`    ares config set mcpServers.${name}.trusted true`));
      return 0;
    }
    case "remove": {
      if (name === void 0) throw invalidArgument("Usage: ares mcp remove <name>");
      if (config.mcpServers[name] === void 0) {
        throw invalidArgument(`No MCP server named "${name}".`);
      }
      await app.config.unset(`mcpServers.${name}`);
      out(`${palette.success(SYMBOLS.check)} Removed "${name}".`);
      return 0;
    }
    case "enable":
    case "disable": {
      if (name === void 0) throw invalidArgument(`Usage: ares mcp ${action} <name>`);
      if (config.mcpServers[name] === void 0) {
        throw invalidArgument(`No MCP server named "${name}".`);
      }
      await app.config.set(`mcpServers.${name}.enabled`, action === "enable");
      out(`${palette.success(SYMBOLS.check)} ${name} ${action}d.`);
      return 0;
    }
    case "env": {
      if (name === void 0 || rest.length === 0) {
        throw invalidArgument(
          "Usage: ares mcp env <name> KEY=VALUE [KEY=VALUE...]",
          "Values are stored in the config file (mode 0600) and never printed back."
        );
      }
      const existing = config.mcpServers[name];
      if (existing === void 0) throw invalidArgument(`No MCP server named "${name}".`);
      const env2 = { ...existing.env };
      for (const pair of rest) {
        const separator = pair.indexOf("=");
        if (separator <= 0) {
          throw invalidArgument(`"${pair}" is not in KEY=VALUE form.`);
        }
        env2[pair.slice(0, separator)] = pair.slice(separator + 1);
      }
      await app.config.set(`mcpServers.${name}.env`, env2);
      out(`${palette.success(SYMBOLS.check)} Updated environment for "${name}":`);
      for (const key of Object.keys(env2)) out(`    ${key}=***`);
      return 0;
    }
    case "test": {
      if (name === void 0) throw invalidArgument("Usage: ares mcp test <name>");
      const entry = config.mcpServers[name];
      if (entry === void 0) throw invalidArgument(`No MCP server named "${name}".`);
      out(`Connecting to "${name}"\u2026`);
      const registry2 = new ToolRegistry({
        defaultTimeoutMs: config.tools.timeoutMs,
        maxResultChars: config.tools.maxResultChars,
        logger: app.logger
      });
      const manager = new McpManager(registry2, app.logger);
      try {
        const reports = await manager.connectAll({
          ...config,
          // Test exactly one server, whatever else is configured.
          mcpServers: { [name]: { ...entry, enabled: true } }
        });
        const report = reports[0];
        if (report === void 0 || !report.connected) {
          out(`${palette.error(SYMBOLS.cross)} ${report?.detail ?? "no response"}`);
          return 1;
        }
        out(`${palette.success(SYMBOLS.check)} Connected \u2014 ${report.detail}`);
        out(`  ${report.toolCount} tool(s):`);
        for (const tool of registry2.list()) {
          out(`    ${palette.dim(tool.risk.padEnd(11))} ${tool.name}`);
        }
        return 0;
      } finally {
        await manager.disconnectAll();
      }
    }
    default:
      throw invalidArgument(
        `Unknown mcp action "${action}".`,
        "Available: list, add, remove, enable, disable, env, test."
      );
  }
}

// src/cli/commands/run.ts
init_theme();
async function runCommand(app, prompt, options) {
  await ensureWorkspaceTrusted(app, (workspace) => renderTrustPrompt(workspace));
  const config = await app.config.load();
  const palette = createPalette(resolveColorEnabled(config.ui.color, process.stderr));
  const ceiling = options.allowDestructive === true ? "destructive" : options.allowCommands === true ? "execute" : "write";
  const prompter = async (request) => {
    const flag = request.risk === "destructive" ? "--allow-destructive" : "--allow-commands";
    process.stderr.write(
      `${palette.warning(SYMBOLS.cross)} refused ${request.summary}
  ${request.reasons.join("; ") || `requires ${request.risk} permission`}
  Re-run with ${flag} to permit this.
`
    );
    return {
      answer: "deny",
      note: `This is a non-interactive run. Actions at "${request.risk}" risk are not permitted; re-running with ${flag} would allow it. Continue without this step and say what you could not do.`
    };
  };
  const session = await buildAgentSession({
    app,
    mode: "oneshot",
    prompter,
    promptAbove: ceiling
  });
  const callbacks = {
    onStreamEvent: (event) => {
      if (event.type === "text_delta") process.stdout.write(event.text);
    },
    onIteration: () => {
    },
    onNotice: (message) => {
      if (options.quiet !== true) process.stderr.write(`${palette.dim(`  ${message}`)}
`);
    },
    onToolStart: (event) => {
      if (options.quiet !== true) {
        process.stderr.write(`${palette.dim(`  ${SYMBOLS.pending} ${event.summary}`)}
`);
      }
    },
    onToolFinish: (event) => {
      if (options.quiet === true) return;
      const icon = event.result.isError ? palette.error(SYMBOLS.cross) : palette.success(SYMBOLS.check);
      process.stderr.write(`  ${icon} ${palette.dim(event.summary)}
`);
    }
  };
  const audit = createAuditLog(session.guard.root);
  void audit.logEvent(`Run command \u2014 provider: ${session.provider.id}, model: ${session.provider.model}`);
  void audit.logUserMessage(prompt);
  try {
    const startedAt = Date.now();
    const outcome = await session.loop.run(prompt, callbacks);
    process.stdout.write("\n");
    void audit.logAssistantResponse({
      content: "(see stdout for full output)",
      usage: outcome.usage,
      model: session.provider.model,
      provider: session.provider.id,
      turnDurationMs: Date.now() - startedAt,
      toolCalls: outcome.toolCalls,
      status: outcome.status,
      measured: outcome.usageMeasured
    });
    switch (outcome.status) {
      case "completed":
        return 0;
      case "aborted":
        process.stderr.write(`${palette.warning("Interrupted.")}
`);
        return 130;
      case "budget_exhausted":
      case "stalled":
        process.stderr.write(
          `${palette.warning(`Stopped early (${outcome.status.replace("_", " ")}) after ${outcome.iterations} steps.`)}
`
        );
        return 2;
      case "failed":
        process.stderr.write(
          `${palette.error(formatUserError(outcome.error, { debug: app.options.debug === true }))}
`
        );
        return 1;
    }
  } finally {
    await session.dispose();
  }
}

// src/cli/program.ts
init_theme();
async function runCli(argv) {
  const program = new Command();
  let exitCode2 = 0;
  program.name("ares").description("ARES \u2014 Autonomous Reasoning & Execution System").version("1.0.0", "-v, --version", "Print the version and exit").option("--debug", "Verbose diagnostics on stderr").option("--quiet", "Suppress non-essential output").option("-C, --workspace <path>", "Use this directory as the workspace root").option("--no-mcp", "Skip connecting MCP servers").showHelpAfterError("(run `ares --help` for usage)").exitOverride();
  const globals = () => {
    const options = program.opts();
    return {
      ...options.debug === true ? { debug: true } : {},
      ...options.quiet === true ? { quiet: true } : {},
      ...options.workspace !== void 0 ? { workspace: options.workspace } : {},
      // Commander maps `--no-mcp` to `mcp: false`.
      ...options.mcp === false ? { noMcp: true } : {}
    };
  };
  program.command("chat", { isDefault: true }).description("Start an interactive session (default)").action(async () => {
    await chatCommand(createAppContext(globals()));
  });
  program.command("run").description("Execute a single prompt and exit").argument("<prompt>", "What you want ARES to do").option("--allow-commands", "Permit shell command execution without asking").option("--allow-destructive", "Permit irreversible actions without asking (implies --allow-commands)").option("--quiet", "Print only the final answer").action(
    async (prompt, options) => {
      exitCode2 = await runCommand(createAppContext(globals()), prompt, {
        ...options.allowCommands === true ? { allowCommands: true } : {},
        ...options.allowDestructive === true ? { allowDestructive: true } : {},
        ...options.quiet === true ? { quiet: true } : {}
      });
    }
  );
  program.command("config").description("Inspect and change configuration").argument("[action]", "list | get | set | unset | keys | path | reset").argument("[key]", "Configuration key, e.g. agent.maxTokens").argument("[value...]", "Value to set").action(async (action, key, value) => {
    exitCode2 = await configCommand2(createAppContext(globals()), action, key, value);
  });
  program.command("doctor").description("Check the installation, provider connectivity and MCP servers").action(async () => {
    exitCode2 = await doctorCommand(createAppContext(globals()));
  });
  program.command("mcp").description("Manage Model Context Protocol servers").argument("[action]", "list | add | remove | enable | disable | env | test").argument("[name]", "Server name").argument("[args...]", "Command and arguments, or KEY=VALUE pairs").action(async (action, name, args) => {
    exitCode2 = await mcpCommand(createAppContext(globals()), action, name, args);
  });
  program.command("models").description("List available Bedrock models in your account").action(async () => {
    const { modelsCommand: modelsCommand2 } = await Promise.resolve().then(() => (init_models(), models_exports));
    exitCode2 = await modelsCommand2(createAppContext(globals()));
  });
  program.addHelpText(
    "after",
    `
Examples:
  ares                                    start an interactive session
  ares run "explain the auth flow"        one-shot question, answer on stdout
  ares run "add a health endpoint" --allow-commands
  ares doctor                             diagnose setup problems
  ares config set provider ollama         choose an LLM backend
  ares mcp add fs npx -y @modelcontextprotocol/server-filesystem .

First run:
  1. ares config set provider ollama      (or bedrock / ollama-cloud / gateway)
  2. ares doctor                          confirm it is reachable
  3. ares                                 start working
`
  );
  try {
    await program.parseAsync([...argv], { from: "user" });
    return exitCode2;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.code === "commander.helpDisplayed" || error.code === "commander.version") return 0;
      if (error.code === "commander.help") return 0;
      return error.exitCode === 0 ? 0 : 1;
    }
    const palette = createPalette(resolveColorEnabled("auto", process.stderr));
    const debug = process.argv.includes("--debug");
    process.stderr.write(`${palette.error(formatUserError(error, { debug }))}
`);
    const aresError = toAresError(error);
    return aresError.code === "AGENT_ABORTED" ? 130 : 1;
  }
}

// src/index.ts
process.on("unhandledRejection", (reason) => {
  process.stderr.write(
    `ARES hit an unexpected error: ${reason instanceof Error ? reason.message : String(reason)}
This is a bug. Re-run with --debug for details.
`
  );
  process.exitCode = 1;
});
process.on("uncaughtException", (error) => {
  process.stderr.write(
    `ARES hit an unexpected error: ${error.message}
This is a bug. Re-run with --debug for details.
`
  );
  process.exit(1);
});
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
});
var exitCode = await runCli(process.argv.slice(2));
process.exitCode = exitCode;
//# sourceMappingURL=index.js.map
//# sourceMappingURL=index.js.map