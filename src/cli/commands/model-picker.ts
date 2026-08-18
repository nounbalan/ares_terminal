import { render } from 'ink';
import React from 'react';
import type { AresConfig } from '../../config/schema.js';
import type { Logger } from '../../kernel/logger.js';
import {
  contextWindowForModel,
  listBedrockModels,
} from '../../llm/providers/bedrock-models.js';
import { createPalette, resolveColorEnabled, SYMBOLS } from '../render/theme.js';
import { SelectPrompt } from '../ui/prompts.js';
import type { SelectOption } from '../ui/types.js';

/**
 * Interactive model picker for Bedrock.
 *
 * Called when:
 *  - Provider is bedrock
 *  - The user hasn't explicitly set a model (still on the default)
 *  - `ARES_CODE_USE_BEDROCK=1` is set, indicating they want env-based setup
 *
 * Lists available models from the account and lets the user choose.
 * Returns the selected model ID, or undefined if cancelled/failed.
 */
export async function pickBedrockModel(
  config: AresConfig,
  logger: Logger,
): Promise<{ modelId: string; contextWindow: number } | undefined> {
  const palette = createPalette(resolveColorEnabled(config.ui.color));

  process.stderr.write(`${palette.dim('Fetching available Bedrock models…')}\n`);

  const models = await listBedrockModels({
    region: config.bedrock.region,
    profile: config.bedrock.profile,
    logger,
  });

  if (models.length === 0) {
    process.stderr.write(
      `${palette.error(SYMBOLS.cross)} No models available in ${config.bedrock.region}.\n` +
        `  Ensure your AWS credentials are valid and you have model access enabled.\n` +
        `  Verify with: aws bedrock list-foundation-models --region ${config.bedrock.region}\n`,
    );
    return undefined;
  }

  process.stderr.write(
    `${palette.success(SYMBOLS.check)} Found ${models.length} model(s) in ${config.bedrock.region}.\n\n`,
  );

  // If not a TTY, we can't prompt — just list and use default
  if (process.stdin.isTTY !== true) {
    process.stderr.write(`Available models:\n`);
    for (const model of models.slice(0, 20)) {
      process.stderr.write(`  ${model.modelId} (${model.provider} · ${model.kind})\n`);
    }
    process.stderr.write(
      `\nSet a model: ares config set bedrock.model <model-id>\n`,
    );
    return undefined;
  }

  // Interactive selection via Ink
  const options: SelectOption[] = models.map((model) => ({
    key: model.modelId,
    label: `${model.name} (${model.provider})`,
    detail: model.kind === 'inference-profile' ? 'cross-region' : 'foundation',
  }));

  return new Promise<{ modelId: string; contextWindow: number } | undefined>((resolve) => {
    let settled = false;
    const finish = (option: SelectOption | undefined): void => {
      if (settled) return;
      settled = true;
      instance.unmount();
      if (option === undefined) {
        resolve(undefined);
        return;
      }
      resolve({
        modelId: option.key,
        contextWindow: contextWindowForModel(option.key),
      });
    };

    const instance = render(
      React.createElement(SelectPrompt, {
        title: 'Select a Bedrock model',
        options,
        hint: `Region: ${config.bedrock.region} · ${models.length} available`,
        onSelect: (option: SelectOption) => finish(option),
        onCancel: () => finish(undefined),
      }),
      { exitOnCtrlC: true },
    );

    void instance.waitUntilExit().then(() => finish(undefined));
  });
}

/**
 * Check whether model selection should be triggered.
 *
 * Returns true when:
 * - Provider is bedrock
 * - ARES_CODE_USE_BEDROCK env is set (indicating env-based setup flow)
 * - User hasn't already explicitly configured a model
 */
export function shouldPromptModelSelection(config: AresConfig): boolean {
  const envBedrock = process.env['ARES_CODE_USE_BEDROCK'];
  if (envBedrock !== '1' && envBedrock?.toLowerCase() !== 'true') return false;
  if (config.provider !== 'bedrock') return false;
  // If promptModelSelection is explicitly set, honour it
  if (config.bedrock.promptModelSelection) return true;
  return false;
}
