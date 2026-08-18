import { Box, Text } from 'ink';
import React from 'react';
import { bannerLines } from '../render/banner.js';
import { BRAND, terminalWidth } from '../render/theme.js';

interface HeaderProps {
  readonly provider: string;
  readonly model: string;
  readonly workspace: string;
  readonly version: string;
  readonly showBanner: boolean;
  readonly mcpServers: readonly { name: string; tools: number }[];
  readonly toolCount: number;
}

/**
 * Session header: the ARES banner plus a summary of what is actually loaded.
 *
 * The summary reports tool and MCP counts because "which tools does this session
 * have" was previously unanswerable without reading the source — MCP connection
 * results were written to stderr before Ink took over the screen and were
 * immediately scrolled away.
 */
export function Header({
  provider,
  model,
  workspace,
  version,
  showBanner,
  mcpServers,
  toolCount,
}: HeaderProps): React.ReactElement {
  const width = terminalWidth();
  const logo = showBanner ? bannerLines({ width, version }) : [];
  const project = workspace.split(/[/\\]/).filter(Boolean).pop() ?? workspace;
  // Strip a provider-specific prefix and any version suffix so the label stays
  // readable: `us.anthropic.claude-sonnet-4-20250514-v1:0` → `claude-sonnet-4`.
  const modelLabel = shortModel(model);
  const mcpSummary = mcpServers
    .filter((server) => server.tools > 0)
    .map((server) => `${server.name} (${server.tools})`)
    .join(', ');

  return (
    <Box flexDirection="column" marginBottom={1}>
      {logo.length > 0 && (
        <Box flexDirection="column">
          {logo.map((line, index) => (
            <Text key={index} color={BRAND}>
              {line}
            </Text>
          ))}
        </Box>
      )}

      <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} marginTop={logo.length > 0 ? 1 : 0}>
        <Text>
          <Text bold color={BRAND}>
            ARES
          </Text>
          <Text dimColor>{` v${version}`}</Text>
        </Text>
        <Text>
          <Text dimColor>Model    </Text>
          <Text>{modelLabel}</Text>
          <Text dimColor>{` via ${provider}`}</Text>
        </Text>
        <Text>
          <Text dimColor>Project  </Text>
          <Text>{project}</Text>
        </Text>
        <Text>
          <Text dimColor>Tools    </Text>
          <Text>{toolCount}</Text>
          {mcpSummary !== '' ? <Text dimColor>{`  ·  mcp: ${mcpSummary}`}</Text> : null}
        </Text>
      </Box>

      <Box marginTop={1}>
        <Text dimColor>
          {'Type a request, or /help for commands. Esc interrupts, Ctrl+Z undoes, Ctrl+C exits.'}
        </Text>
      </Box>
    </Box>
  );
}

export function shortModel(model: string): string {
  if (model === '') return 'unknown';
  const tail = model.split('/').pop() ?? model;
  // Drop a trailing `-vN:M` or `:tag`, and a leading region/vendor prefix.
  return tail
    .replace(/-v\d+:\d+$/, '')
    .replace(/^(us|eu|apac)\./, '')
    .replace(/^anthropic\./, '');
}
