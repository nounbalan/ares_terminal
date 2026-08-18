import { listBedrockModels } from '../../llm/providers/bedrock-models.js';
import type { AppContext } from '../bootstrap.js';
import { createPalette, resolveColorEnabled, SYMBOLS } from '../render/theme.js';

/**
 * `ares models` — list available Bedrock models.
 *
 * Uses the configured region and credentials to query the account's available
 * foundation models and inference profiles. Useful for discovering what to set
 * as `bedrock.model`.
 */
export async function modelsCommand(app: AppContext): Promise<number> {
  const config = await app.config.load();
  const palette = createPalette(resolveColorEnabled(config.ui.color));
  const out = (text: string): void => {
    process.stdout.write(`${text}\n`);
  };

  if (config.provider !== 'bedrock') {
    out(
      `${palette.warning(SYMBOLS.warning)} The active provider is "${config.provider}", not bedrock.` +
        `\n  Set it with: ares config set provider bedrock` +
        `\n  Or: export ARES_CODE_USE_BEDROCK=1`,
    );
    out('');
    out('Listing Bedrock models anyway…');
    out('');
  }

  const region = config.bedrock.region;
  out(`${palette.dim(`Region: ${region}`)}`);
  out(`${palette.dim(`Current model: ${config.bedrock.model}`)}`);
  out('');

  try {
    const models = await listBedrockModels({
      region,
      profile: config.bedrock.profile,
      logger: app.logger,
    });

    if (models.length === 0) {
      out(
        `${palette.error(SYMBOLS.cross)} No models available.` +
          `\n  Check your AWS credentials and model access in the Bedrock console.` +
          `\n  Verify: aws bedrock list-foundation-models --region ${region}`,
      );
      return 1;
    }

    // Group by provider
    const grouped = new Map<string, (typeof models)[number][]>();
    for (const model of models) {
      const bucket = grouped.get(model.provider) ?? [];
      bucket.push(model);
      grouped.set(model.provider, bucket);
    }

    out(`${palette.success(SYMBOLS.check)} ${models.length} model(s) available:\n`);

    for (const [provider, providerModels] of grouped) {
      out(palette.bold(`  ${provider}`));
      for (const model of providerModels) {
        const tag = model.kind === 'inference-profile' ? palette.dim(' [cross-region]') : '';
        const current = model.modelId === config.bedrock.model ? palette.success(' ← current') : '';
        out(`    ${model.modelId}${tag}${current}`);
        if (model.name !== model.modelId) {
          out(`      ${palette.dim(model.name)}`);
        }
      }
      out('');
    }

    out(palette.dim('Set a model:'));
    out(palette.dim('  ares config set bedrock.model <model-id>'));
    out('');
    out(palette.dim('Or with environment:'));
    out(palette.dim('  export ARES_CODE_USE_BEDROCK=1'));
    out(palette.dim('  export AWS_REGION=us-east-1'));
    out(palette.dim('  export AWS_ACCESS_KEY_ID="..."'));
    out(palette.dim('  export AWS_SECRET_ACCESS_KEY="..."'));

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    out(`${palette.error(SYMBOLS.cross)} Failed to list models: ${message}`);
    out(palette.dim('  Check your AWS credentials are valid:'));
    out(palette.dim('    aws sts get-caller-identity'));
    return 1;
  }
}
