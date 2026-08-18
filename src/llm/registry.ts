import type { AresConfig, ProviderId } from '../config/schema.js';
import { AresError, configError } from '../kernel/errors.js';
import type { Logger } from '../kernel/logger.js';
import type { LLMProvider } from './provider.js';
import { BedrockProvider } from './providers/bedrock.js';
import { GatewayProvider } from './providers/gateway.js';
import { OllamaProvider } from './providers/ollama.js';

/**
 * Provider construction.
 *
 * A registry of factories rather than a `switch`, so a new provider is a
 * `register()` call and does not require editing a function that every provider
 * already depends on. `describeProviders()` exists so `ares doctor` and
 * `/provider` can enumerate what is available and whether each is configured,
 * without instantiating anything (instantiating Ollama Cloud without a key
 * throws by design).
 */

export interface ProviderFactory {
  readonly id: ProviderId;
  readonly label: string;
  /** Human-readable readiness check that does not touch the network. */
  readiness(config: AresConfig): { ready: boolean; detail: string };
  create(config: AresConfig, logger: Logger): LLMProvider;
}

const factories = new Map<ProviderId, ProviderFactory>();

export function registerProvider(factory: ProviderFactory): void {
  factories.set(factory.id, factory);
}

export function createProvider(config: AresConfig, logger: Logger): LLMProvider {
  const factory = factories.get(config.provider);
  if (!factory) {
    throw configError(
      `Unknown provider "${config.provider}".`,
      `Choose one of: ${[...factories.keys()].join(', ')}.`,
    );
  }
  const readiness = factory.readiness(config);
  if (!readiness.ready) {
    throw new AresError(`Provider "${factory.label}" is not configured.`, {
      code: 'CONFIG_MISSING',
      hint: readiness.detail,
    });
  }
  return factory.create(config, logger);
}

export function describeProviders(
  config: AresConfig,
): readonly { id: ProviderId; label: string; active: boolean; ready: boolean; detail: string }[] {
  return [...factories.values()].map((factory) => {
    const readiness = factory.readiness(config);
    return {
      id: factory.id,
      label: factory.label,
      active: factory.id === config.provider,
      ready: readiness.ready,
      detail: readiness.detail,
    };
  });
}

/* ── Built-in providers ──────────────────────────────────────────────────── */

registerProvider({
  id: 'ollama',
  label: 'Ollama (local)',
  readiness: (config) => ({
    ready: true,
    detail: `${config.ollama.baseUrl} · ${config.ollama.model}`,
  }),
  create: (config, logger) =>
    new OllamaProvider({
      id: 'ollama',
      baseUrl: config.ollama.baseUrl,
      model: config.ollama.model,
      numCtx: config.ollama.numCtx,
      requestTimeoutMs: config.network.requestTimeoutMs,
      streamIdleTimeoutMs: config.network.streamIdleTimeoutMs,
      retryAttempts: config.network.retryAttempts,
      logger: logger.child({ provider: 'ollama' }),
    }),
});

registerProvider({
  id: 'ollama-cloud',
  label: 'Ollama Cloud',
  readiness: (config) =>
    config.ollamaCloud.apiKey === undefined
      ? { ready: false, detail: 'Run `ares config set ollamaCloud.apiKey <KEY>` (create one at ollama.com).' }
      : { ready: true, detail: `${config.ollamaCloud.baseUrl} · ${config.ollamaCloud.model}` },
  create: (config, logger) =>
    new OllamaProvider({
      id: 'ollama-cloud',
      baseUrl: config.ollamaCloud.baseUrl,
      model: config.ollamaCloud.model,
      numCtx: config.ollamaCloud.numCtx,
      ...(config.ollamaCloud.apiKey !== undefined ? { apiKey: config.ollamaCloud.apiKey } : {}),
      requestTimeoutMs: config.network.requestTimeoutMs,
      streamIdleTimeoutMs: config.network.streamIdleTimeoutMs,
      retryAttempts: config.network.retryAttempts,
      logger: logger.child({ provider: 'ollama-cloud' }),
    }),
});

registerProvider({
  id: 'bedrock',
  label: 'AWS Bedrock',
  readiness: (config) => ({
    ready: true,
    detail: `${config.bedrock.region} · ${config.bedrock.model}${
      config.bedrock.profile !== undefined ? ` · profile ${config.bedrock.profile}` : ''
    }`,
  }),
  create: (config, logger) =>
    new BedrockProvider({
      region: config.bedrock.region,
      model: config.bedrock.model,
      ...(config.bedrock.profile !== undefined ? { profile: config.bedrock.profile } : {}),
      contextWindow: config.bedrock.contextWindow,
      requestTimeoutMs: config.network.requestTimeoutMs,
      retryAttempts: config.network.retryAttempts,
      logger: logger.child({ provider: 'bedrock' }),
    }),
});

registerProvider({
  id: 'gateway',
  label: 'HTTP gateway',
  readiness: (config) =>
    config.gateway.baseUrl === undefined
      ? {
          ready: false,
          detail:
            'Run `ares config set gateway.baseUrl https://your-gateway.example`. ARES ships no default endpoint — point this at infrastructure you control.',
        }
      : { ready: true, detail: config.gateway.baseUrl },
  create: (config, logger) => {
    /* istanbul ignore if — guarded by readiness() */
    if (config.gateway.baseUrl === undefined) {
      throw configError('gateway.baseUrl is not set.');
    }
    return new GatewayProvider({
      baseUrl: config.gateway.baseUrl,
      ...(config.gateway.apiKey !== undefined ? { apiKey: config.gateway.apiKey } : {}),
      ...(config.gateway.model !== undefined ? { model: config.gateway.model } : {}),
      contextWindow: config.gateway.contextWindow,
      requestTimeoutMs: config.network.requestTimeoutMs,
      streamIdleTimeoutMs: config.network.streamIdleTimeoutMs,
      retryAttempts: config.network.retryAttempts,
      logger: logger.child({ provider: 'gateway' }),
    });
  },
});
