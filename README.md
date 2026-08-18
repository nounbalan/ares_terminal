# ARES — Autonomous Reasoning & Execution System

A terminal-based AI coding agent that reads your codebase, makes changes, runs commands, and manages git — powered by AWS Bedrock, local Ollama, or any compatible LLM.

## Requirements

- Node.js 20+
- An LLM provider (see below)

## Installation

```bash
cd ares
npm install
npm run build
npm link        # makes `ares` available globally
```

## Quick Start

### Option A: Local Ollama (free)

```bash
ollama pull qwen2.5-coder:7b     # or llama3.1, codellama, etc.
ares config set provider ollama
ares config set ollama.model qwen2.5-coder:7b
ares
```

### Option B: AWS Bedrock (Claude)

```bash
export ARES_CODE_USE_BEDROCK=1
export AWS_ACCESS_KEY_ID="..."
export AWS_SECRET_ACCESS_KEY="..."
export AWS_REGION="us-east-1"
ares
```

Or persist it:
```bash
ares config set provider bedrock
ares config set bedrock.region us-east-1
ares config set bedrock.model us.anthropic.claude-sonnet-4-20250514-v1:0
ares doctor    # verify credentials and model access
ares
```

### Option C: Ollama Cloud

```bash
ares config set provider ollama-cloud
ares config set ollamaCloud.apiKey <YOUR_KEY>
ares
```

## Providers

| Provider | Config | Auth | Notes |
|----------|--------|------|-------|
| `ollama` | `ollama.baseUrl`, `ollama.model` | None | Local, free. Supports Qwen2.5, Llama3, etc. |
| `ollama-cloud` | `ollamaCloud.apiKey`, `ollamaCloud.model` | Bearer token | Hosted Ollama |
| `bedrock` | `bedrock.region`, `bedrock.model` | AWS credential chain | Claude, Nova, Llama, Mistral |
| `gateway` | `gateway.baseUrl`, `gateway.apiKey` | Optional Bearer | Self-hosted HTTP relay |

Environment variables override config:
- `ARES_CODE_USE_BEDROCK=1` → auto-selects bedrock provider
- `AWS_REGION` → overrides `bedrock.region`
- `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` → handled by AWS SDK

## CLI Commands

| Command | Description |
|---------|-------------|
| `ares` | Start an interactive chat session (default) |
| `ares run "<prompt>"` | Execute a single prompt and exit |
| `ares config [action] [key] [value]` | Inspect and change configuration |
| `ares doctor` | Check installation, providers, MCP servers |
| `ares mcp [action] [name] [args]` | Manage MCP servers |
| `ares models` | List available Bedrock models |

### `ares run` flags

```bash
ares run "add a health endpoint" --allow-commands    # permit shell execution
ares run "deploy" --allow-destructive                # permit irreversible actions
ares run "summarise" --quiet                         # only final answer on stdout
```

## Slash Commands (in chat)

| Command | Aliases | Description |
|---------|---------|-------------|
| `/help` | `/?` | List all commands and keybindings |
| `/models` | `/model` | **Switch models** for the current provider (live, no restart) |
| `/provider` | `/changeprovider` | Switch LLM provider (live, no restart) |
| `/checkpoint` | `/save`, `/cp` | Save/restore/list named conversation checkpoints |
| `/export` | | Export conversation to Markdown or JSON file |
| `/clear` | | Start fresh, discard session |
| `/compact [n]` | | Drop older messages, keep last n |
| `/resume` | | Reload saved session for this workspace |
| `/undo` | | Revert last file changes |
| `/usage` | `/cost` | Token usage, context utilisation, cost |
| `/tools` | | List available tools with risk tiers |
| `/config` | | View/change settings, setup integrations |
| `/permissions` | | Show/reset session approvals |
| `/status` | | Session details, audit log path |
| `/quit` | `/exit` | Exit |

## Keybindings

| Key | Action |
|-----|--------|
| `Esc` | Interrupt current turn or cancel prompt |
| `Ctrl+Z` | Undo last file changes |
| `Ctrl+C` | Exit |
| `Tab` | Complete a slash command |
| `↑` / `↓` | Recall previous input |

## Model Switching

Switch models live inside a session — no restart needed:

```
/models                          # interactive picker (queries your provider)
/models qwen2.5-coder:7b        # direct switch
/provider ollama                 # switch provider + model in one step
/provider bedrock                # switch to Bedrock Claude
```

For Ollama, lists models you've pulled (`ollama list`).
For Bedrock, queries your account's available models and inference profiles.

## Checkpoints & Export

```
/checkpoint save before-refactor     # manual named save
/checkpoint                          # interactive picker to restore
/checkpoint list                     # list all checkpoints
/checkpoint restore <name>           # restore by name
/export                              # export as ares-chat-export.md
/export chat.json --json             # export as JSON
```

Auto-checkpoints are saved after every completed turn, named by the first few words of your message (e.g., `003-create-a-gcd-function`).

## Token Usage & Audit

Every turn is logged to an append-only audit file:

```
~/Library/Application Support/ares/state/sessions/<hash>.audit.txt
```

Contains per-turn: input/output tokens, cost estimate, tool calls, duration, and status. Grep-able `USAGE_LINE` entries for spreadsheet import.

View in-session: `/usage` or `/status` (shows the audit log path).

## Session Persistence

- **Auto-saved** after every turn to a JSON file (latest state)
- **Resumed** with `/resume` on next startup
- **Context restored** by sending the full message history back to the model
- **Auto-compacted** when approaching the model's context window limit

## MCP Servers

```bash
ares mcp add fs npx -y @modelcontextprotocol/server-filesystem .
ares mcp test fs
ares mcp env fs SECRET_KEY=value
ares mcp list
ares mcp enable/disable <name>
```

## Security

- **Workspace confinement** — all file tools sandboxed to project root (symlink-aware)
- **Command policy** — shell commands classified by risk (read/write/execute/destructive)
- **Permission prompts** — writes and commands require explicit approval
- **Destructive actions** — always confirmed, can never be blanket-approved
- **Secret scanning** — warns when code about to be written contains credentials
- **Environment filtering** — MCP servers and shell commands don't inherit your secrets
- **Config at 0600** — credential file is owner-readable only
- **Audit trail** — every interaction logged

## Supported Local Models

Models tested with ARES tool calling:

| Model | Tool Calling | Notes |
|-------|-------------|-------|
| `qwen2.5-coder:7b` / `14b` | ✅ | May output tool calls as JSON in content (handled automatically) |
| `llama3.1:8b` / `70b` | ✅ | Native tool calling support |
| `codellama:13b` | ⚠️ | Limited tool support |
| `deepseek-coder` | ⚠️ | May not follow tool schemas reliably |

ARES includes a fallback parser that detects tool-call JSON embedded in text responses — so models that don't use the structured `tool_calls` field still work.

## Development

```bash
npm run dev          # watch mode (rebuild on changes)
npm run typecheck    # type-check without emit
npm run test         # run test suite
npm run verify       # typecheck + test + build
```

## Architecture

```
src/
├── domain/        Data models (messages, streams, tools, usage)
├── kernel/        Infrastructure (errors, logging, fs, paths, async, redaction)
├── config/        Configuration schema, persistence, env overrides
├── security/      Workspace guard, command policy, trust, secret scan
├── llm/           Provider abstraction + Bedrock, Ollama, Gateway implementations
├── agent/         Agentic loop, context management, permissions, prompt, tool executor
├── tools/         Built-in tools (fs, git, shell) and registry
├── mcp/           Model Context Protocol client and manager
├── slash/         In-chat slash command system
├── session/       Conversation persistence, audit logging, checkpoints
└── cli/           CLI program, commands, Ink UI components, chat controller
```

## License

UNLICENSED — Private
