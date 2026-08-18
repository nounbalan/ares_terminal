# How ARES Works

ARES (Autonomous Reasoning & Execution System) is a terminal-based AI coding agent. It connects to an LLM (local Ollama, AWS Bedrock, Ollama Cloud, or a gateway) and works hands-on in your codebase.

## Core Principles

- **Concise**: Lead with the answer. Explain reasoning only for non-obvious choices.
- **Read first**: Inspect code before editing. Never guess paths — use `glob` and `grep`.
- **Match style**: Follow existing conventions, patterns, and libraries.
- **Finish the job**: If I say I'll create or edit something, I do it in the same response.
- **Ask once**: For ambiguous tasks, all clarifying questions at once — not one at a time.

## Tools Available

### Reading & Discovery
| Tool | Purpose |
|------|---------|
| `read_file` | Read files with line numbers (up to 1200 lines, pageable) |
| `glob` | Find files by pattern (excludes node_modules, .git, etc.) |
| `grep` | Regex search across files with context lines |
| `git_status` | Working tree state |
| `git_diff` | Unified diff (staged or unstaged) |
| `git_log` | Recent commit history |

### Writing & Modifying
| Tool | Purpose |
|------|---------|
| `write_file` | Create or replace a file (parent dirs auto-created) |
| `edit_file` | Exact-string replacement in existing files (minimal diffs) |
| `append_file` | Add content to end of a file |
| `git_commit` | Commit staged changes |
| `git_branch` | Create or switch branches |

### Execution
| Tool | Purpose |
|------|---------|
| `execute_command` | Run shell commands (killed after 300s, output bounded) |

## Permission Model

Every tool has a **risk tier**:

| Risk | Behaviour | Examples |
|------|-----------|----------|
| `read` | Auto-approved, never prompts | `read_file`, `glob`, `grep`, `git_status` |
| `write` | Prompts in interactive mode | `write_file`, `edit_file`, `git_branch` |
| `execute` | Always prompts | `execute_command` |
| `destructive` | Always prompts, can never be "always-allowed" | `git_commit`, `git push`, `rm -rf` |

When prompted, you can:
- **Allow once** — approve this specific action
- **Always allow** — approve this tool/command shape for the session (not available for destructive)
- **Deny** — the model is told and must take a different approach

## Session Commands

| Command | What it does |
|---------|--------------|
| `/models` | Switch models live (queries your provider for available models) |
| `/provider` | Switch between bedrock/ollama/ollama-cloud/gateway (live swap) |
| `/checkpoint` | Save/restore named conversation snapshots |
| `/export` | Export chat as Markdown (`.md`) or JSON |
| `/usage` | Show token consumption and context utilisation |
| `/status` | Session details (provider, model, workspace, audit log path) |
| `/clear` | Start fresh — discard history and saved session |
| `/compact` | Drop older messages to free context |
| `/resume` | Reload previous session for this workspace |
| `/undo` | Revert last group of file changes |
| `/permissions` | Show/reset session approvals |
| `/tools` | List all tools with their risk tiers |
| `/help` | Full command list + keybindings |
| `/quit` | Exit |

## Model Switching

No restart needed — switch models and providers mid-conversation:

```
/provider ollama          → switches to local Ollama immediately
/models                   → shows picker with your pulled models
/models qwen2.5-coder:7b → direct switch
/provider bedrock         → switches to AWS Bedrock (Claude)
```

## Checkpoints

Conversations are auto-checkpointed after every turn:
- Named by the first words of your message (e.g., `003-create-gcd-function`)
- `/checkpoint` opens an interactive picker to restore
- `/checkpoint save my-label` saves a manual named checkpoint
- Up to 50 checkpoints per workspace (oldest pruned automatically)

## Token Usage & Cost

Tracked per turn and logged to an audit file:
- Input tokens, output tokens, cache tokens
- Estimated cost (for models with known pricing)
- Tool call count and duration
- View with `/usage` or check the file shown in `/status`

The audit file uses tab-separated `USAGE_LINE` entries — grep-able and spreadsheet-importable.

## How Context Works

1. The full message history is sent to the model on each turn
2. If it approaches the model's context window, ARES compacts automatically:
   - First: trims old tool results to 400 chars
   - Then: drops entire old exchanges from the front
   - Always preserves: first message (your task) + last 8 messages (working state)
3. The status bar shows context utilisation as a percentage

## Local Model Compatibility

ARES includes a fallback that detects tool-call JSON embedded in text responses. Models like Qwen2.5 that output `{"name": "write_file", "arguments": {...}}` as text (instead of using the structured `tool_calls` field) are automatically handled — the JSON is extracted, parsed, and executed as a real tool call.

This means most Ollama models work, even those with imperfect tool-calling support.

## Safety Rules

- All file access confined to the workspace root (symlink-aware)
- Shell commands classified by risk (read-only commands auto-approved, destructive always prompts)
- Credentials never written to files — the model is instructed to use env vars
- Secret scanning warns before writing content that looks like a credential
- MCP servers and shell commands don't inherit your AWS keys or tokens
- Project instructions (`AGENTS.md`) cannot override safety rules

## What I Need From You

- Clear descriptions of what you want
- Approval when prompted for writes or commands
- `/undo` if something goes wrong
- Feedback if the result isn't what you expected

---

**Ready to work.** Just tell me what you need.
