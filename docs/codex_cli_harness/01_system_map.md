# System Map

## Зона ответственности

Этот файл отвечает за верхнеуровневую карту Codex CLI Harness: какие слои существуют, где они живут в upstream repo и как между ними идет управление.

Он не описывает подробности конкретных инструментов, sandbox или config. Для этого есть соседние файлы:

- core loop: [02_agent_loop_core.md](02_agent_loop_core.md)
- tools/sandbox: [05_tools_exec_sandbox_permissions.md](05_tools_exec_sandbox_permissions.md)
- protocol/session persistence: [06_protocol_events_sessions_rollout.md](06_protocol_events_sessions_rollout.md)
- app-server API: [09_app_server_remote_control.md](09_app_server_remote_control.md)

## Repository Shape

В актуальном upstream Codex CLI основной runtime живет в Rust workspace `codex-rs/`. Исторический/packaging слой `codex-cli/` остается в repo, но главный harness decomposition виден именно через Rust crates.

Крупные блоки:

| Path | Роль |
|------|------|
| `codex-rs/cli` | Top-level binary command router: `codex`, `exec`, `review`, `login`, `mcp`, `plugin`, `app-server`, `remote-control`, `sandbox`, `doctor`, etc. |
| `codex-rs/tui` | Interactive terminal UI: чат, panes, streaming rendering, slash commands, approvals UX. |
| `codex-rs/exec` | Non-interactive mode: один prompt/команда, JSONL/human output, exit status. |
| `codex-rs/core` | Business logic harness: session/thread/turn loop, prompt/context, model client, tool execution coordination, skills/MCP exposure, rollout. |
| `codex-rs/protocol` | Shared data contract: submissions, events, turn/thread/status objects, config-related wire types. |
| `codex-rs/tools` | Tool specs, dynamic tools, tool payload/output normalization. |
| `codex-rs/config` | Config TOML parsing, profile/layer merge, permissions and requirements config. |
| `codex-rs/login`, `chatgpt`, `model-provider*`, `models-manager` | Auth and model/provider catalog support. |
| `codex-rs/sandboxing`, `linux-sandbox`, `windows-sandbox-rs`, `bwrap`, `execpolicy` | Permission and execution isolation. |
| `codex-rs/app-server*` | JSON-RPC app-server, clients, daemon, transport and protocol for rich external clients. |
| `codex-rs/mcp-server`, `codex-mcp`, `rmcp-client` | MCP server/client bridge. |
| `codex-rs/skills`, `core-skills`, `core-plugins`, `plugin` | Skill/plugin discovery, packaging, config and runtime injection. |
| `codex-rs/state`, `thread-store`, `rollout`, `rollout-trace` | Persistence, session history, trace/replay artifacts. |

## Runtime Layers

```text
User / automation client
  |
  |  terminal args, TUI input, JSON-RPC, MCP request
  v
Entry surface
  cli / tui / exec / app-server / mcp-server
  |
  |  normalized thread/start or Op::UserTurn-like request
  v
Core harness
  thread facade -> session loop -> turn loop
  |
  |  prompt input, model settings, available tools
  v
Model client
  Responses API / provider-specific path
  |
  |  streamed response items: messages, reasoning, tool calls
  v
Tool and side-effect layer
  shell, apply_patch, MCP tools, dynamic tools, web/search/image/etc
  |
  |  output items, approvals, errors, diffs
  v
Core harness
  emits events, stores rollout, decides next turn or completion
```

## Control Flow

1. CLI/TUI/exec/app-server parses user input and config overrides.
2. Config layer resolves model, provider, cwd, permission profile, sandbox/approval policy, features, skills/plugins/MCP availability.
3. Core starts or resumes a thread/session.
4. A user turn starts a task-like loop: model request, streamed model output, tool execution, tool outputs, next model request.
5. Each visible action is emitted as protocol events and persisted into rollout/thread storage.
6. The loop stops when the model produces no more tool work, a user interrupts, an approval blocks, or an error reaches a fatal boundary.

Upstream `protocol_v1.md` still uses the terms `Codex`, `Session`, `Task`, `Turn`. Current app-server docs expose a modern `Thread`, `Turn`, `Item` vocabulary. They are not contradictory:

- **Thread** is the persistent conversation/work stream.
- **Session** is the loaded runtime configuration/state for a thread.
- **Turn** is one user-driven model interaction.
- **Item** is a persisted unit inside a turn: user message, reasoning, shell command, file change, tool call, agent message.
- **Task** in older docs is the active execution caused by user input, potentially spanning multiple model/tool iterations.

## Key Design Constraints

### UI Is Not The Harness

The CLI/TUI owns interaction ergonomics, but the important harness semantics live below it. This is why TUI, exec and app-server can all drive the same core concepts.

### Protocol Is A Boundary

`codex-protocol` intentionally stays close to data types and avoids material business logic. That keeps UI clients and app-server clients from binding to private core internals.

### Side Effects Are Mediated

Model output does not write files directly. It asks for shell/tool/patch actions. The core/tool/sandbox path decides whether the action is allowed, needs approval, should be sandboxed, and how its output becomes model-visible.

### Context Is Assembled, Not Accidental

AGENTS.md, environment context, permissions, available skills, plugins/apps, collaboration mode and user request are materialized into structured prompt/input blocks. This makes prompt behavior a harness responsibility, not a scattered UI habit.

### Persistence Is First-Class

Thread history and rollout artifacts are not debug leftovers. They are how resume/fork/list/archive, token usage, app-server clients and post-mortem analysis work.

## What This Means For BitGN-PI

BitGN-PI should not copy Codex CLI commands. It should preserve the same separation:

| Codex CLI Harness | BitGN-PI analogue |
|-------------------|-------------------|
| `codex-rs/core` session/turn loop | `src/pi_harness/session_runner.ts` plus Pi session orchestration |
| `codex-rs/protocol` event model | `audit_log.ts` / `audit_validator.ts` / structured runtime JSONL |
| `codex-rs/tools` and MCP exposure | `src/pi_extensions/bitgn_trial_tools` plus todo/skills |
| sandbox/permissions/approvals | outcome gates, task workspace tool boundary, mutation rules |
| AGENTS.md/context/skills injection | `prompt_builder.ts`, runtime template, harness-owned skills |
| rollout/session persistence | `logs/runtime`, `logs/sessions`, per-trial reports |

The strongest inheritance point is architecture, not implementation language.

