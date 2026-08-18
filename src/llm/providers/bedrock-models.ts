import {
  BedrockClient,
  ListFoundationModelsCommand,
  ListInferenceProfilesCommand,
  type FoundationModelSummary,
} from '@aws-sdk/client-bedrock';
import type { Logger } from '../../kernel/logger.js';

/**
 * Discover available Bedrock models for the configured region/credentials.
 *
 * Returns both foundation models the account has access to and inference
 * profiles (cross-region routing endpoints), because the model ID a user
 * configures can be either form.
 */

export interface BedrockModelInfo {
  /** The model ID to use in `ConverseStreamCommand`. */
  readonly modelId: string;
  /** Human-readable name. */
  readonly name: string;
  /** Provider: anthropic, meta, amazon, etc. */
  readonly provider: string;
  /** Whether it supports streaming converse (what ARES uses). */
  readonly supportsConverse: boolean;
  /** Inference profile or foundation model. */
  readonly kind: 'foundation' | 'inference-profile';
}

export interface ListModelsOptions {
  readonly region: string;
  readonly profile?: string | undefined;
  readonly logger: Logger;
}

/**
 * List all models available in the account.
 *
 * Combines foundation models (filtered to those supporting converse-stream)
 * with inference profiles (cross-region endpoints).
 */
export async function listBedrockModels(options: ListModelsOptions): Promise<readonly BedrockModelInfo[]> {
  const client = new BedrockClient({
    region: options.region,
    ...(options.profile !== undefined ? { profile: options.profile } : {}),
  });

  const models: BedrockModelInfo[] = [];

  // List foundation models
  try {
    const response = await client.send(new ListFoundationModelsCommand({}));
    const foundations = response.modelSummaries ?? [];
    for (const model of foundations) {
      if (!supportsConverseStream(model)) continue;
      models.push({
        modelId: model.modelId ?? '',
        name: model.modelName ?? model.modelId ?? 'unknown',
        provider: model.providerName ?? 'unknown',
        supportsConverse: true,
        kind: 'foundation',
      });
    }
  } catch (error) {
    options.logger.debug('Could not list foundation models.', { error });
  }

  // List inference profiles (cross-region endpoints)
  try {
    const response = await client.send(new ListInferenceProfilesCommand({}));
    const profiles = response.inferenceProfileSummaries ?? [];
    for (const profile of profiles) {
      if (profile.status !== 'ACTIVE') continue;
      models.push({
        modelId: profile.inferenceProfileId ?? '',
        name: profile.inferenceProfileName ?? profile.inferenceProfileId ?? 'unknown',
        provider: extractProvider(profile.inferenceProfileId ?? ''),
        supportsConverse: true,
        kind: 'inference-profile',
      });
    }
  } catch (error) {
    options.logger.debug('Could not list inference profiles.', { error });
  }

  // Sort: inference profiles first (preferred), then by provider, then name
  return models
    .filter((m) => m.modelId !== '')
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'inference-profile' ? -1 : 1;
      if (a.provider !== b.provider) return a.provider.localeCompare(b.provider);
      return a.name.localeCompare(b.name);
    });
}

function supportsConverseStream(model: FoundationModelSummary): boolean {
  const streaming = model.responseStreamingSupported ?? false;
  const modes = model.inferenceTypesSupported ?? [];
  // Must support on-demand inference and streaming
  return streaming && modes.includes('ON_DEMAND');
}

function extractProvider(profileId: string): string {
  // e.g. "us.anthropic.claude-sonnet-4-20250514-v1:0" → "anthropic"
  const parts = profileId.split('.');
  if (parts.length >= 2) return parts[1] ?? 'unknown';
  if (profileId.includes('anthropic')) return 'anthropic';
  if (profileId.includes('meta')) return 'meta';
  if (profileId.includes('amazon')) return 'amazon';
  if (profileId.includes('mistral')) return 'mistral';
  if (profileId.includes('cohere')) return 'cohere';
  return 'unknown';
}

/** Well-known model context windows. Used when a user selects a model interactively. */
export function contextWindowForModel(modelId: string): number {
  const id = modelId.toLowerCase();
  if (id.includes('claude-opus-4') || id.includes('claude-sonnet-4')) return 200_000;
  if (id.includes('claude-3-7-sonnet')) return 200_000;
  if (id.includes('claude-3-5-sonnet')) return 200_000;
  if (id.includes('claude-3-5-haiku')) return 200_000;
  if (id.includes('claude-3-haiku')) return 200_000;
  if (id.includes('claude-3-opus')) return 200_000;
  if (id.includes('nova-pro')) return 300_000;
  if (id.includes('nova-lite')) return 300_000;
  if (id.includes('nova-micro')) return 128_000;
  if (id.includes('llama3')) return 128_000;
  if (id.includes('mistral-large')) return 128_000;
  return 200_000; // conservative default
}
