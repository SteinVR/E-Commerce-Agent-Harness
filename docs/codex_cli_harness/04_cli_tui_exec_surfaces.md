# CLI, TUI And Exec Surfaces

## Зона ответственности

Этот файл описывает user-facing surfaces Codex CLI Harness: top-level command router, interactive TUI and non-interactive execution.

Кодовая зона upstream:

```text
codex-rs/cli/src/main.rs
codex-rs/cli/src/lib.rs
codex-rs/tui/src/
codex-rs/exec/src/
codex-rs/app-server-client/README.md
docs/exec.md
docs/slash_commands.md
```

## Surface vs Harness

Codex has several ways to drive the same underlying agent runtime:

| Surface | Primary user | Runtime role |
|---------|--------------|--------------|
| `codex` interactive TUI | Human in terminal | Conversational UI, streaming events, approvals, session resume. |
| `codex exec` | Scripts/automation | Non-interactive single prompt/task, machine-readable output options. |
| `codex review` | Code review workflow | Specialized prompt/turn mode on same runtime concepts. |
| `codex app-server` | Rich clients / IDE / desktop | JSON-RPC API exposing thread/turn/item primitives. |
| `codex mcp-server` | External MCP clients | Presents Codex as an MCP server. |
| `codex sandbox` | Debug/utility | Run commands under Codex sandbox backends. |
| `codex doctor` | User support | Diagnose install/config/auth/runtime health. |

The core point: surfaces should normalize intent and delegate to the harness. They should not duplicate agent logic.

## Top-Level CLI Router

`codex-rs/cli/src/main.rs` defines the command tree. Observed subcommands include:

- `exec` / alias `e`;
- `review`;
- `login`, `logout`;
- `mcp`, `mcp-server`;
- `plugin`;
- `app-server`;
- `remote-control`;
- `app` on supported desktop platforms;
- `completion`;
- `update`;
- `doctor`;
- `sandbox`;
- `debug`;
- hidden/internal `execpolicy`, `responses-api-proxy`, `stdio-to-uds`;
- `apply` / alias `a`;
- `resume`, `fork`;
- `cloud`;
- `exec-server`;
- `features`.

This router owns command parsing and high-level dispatch. It imports config overrides, feature toggles and auth/config utilities, then calls the appropriate surface/runtime.

## Interactive TUI

The TUI owns:

- terminal rendering;
- input widget and command palette/slash commands;
- streaming assistant text and reasoning display;
- shell command rendering;
- diff rendering;
- approval prompts;
- session resume/fork UI;
- model/config/status indicators;
- keyboard handling and terminal-specific behavior.

It should not own:

- model API semantics;
- sandbox policy decisions;
- tool schemas;
- thread persistence format;
- AGENTS.md discovery semantics.

TUI can be complex without being the architectural center. In upstream Codex, that is exactly the point: TUI is a client of core/app-server concepts.

## Non-Interactive Exec

`codex exec` is the automation surface. Its responsibilities:

- accept prompt/task input without opening TUI;
- resolve config/auth like interactive mode;
- start a thread/turn;
- stream human or JSONL output;
- map final result/error to process exit status;
- avoid requiring interactive approval unless configured paths allow it.

For benchmark harnesses, this is conceptually closer to `session_runner.ts` than the TUI is: run a task, collect events, finish with a machine-checkable outcome.

## Review Surface

`codex review` is a specialized high-level workflow. It still uses the same underlying event/tool/context machinery, but the prompt and completion semantics differ.

For BitGN-PI, review should not be copied as a feature until the base trial loop is stable. A review loop is useful for quality gates, but it should run outside the solver task plane or through a tightly scoped audit path.

## Debug Surfaces

Upstream CLI includes debug routes such as rendering model catalogs or prompt input. This is a sign of harness maturity: if prompt/context assembly is a product of many layers, there must be a way to inspect the final materialized input.

BitGN-PI equivalent:

- audit prompt files under `logs/runtime`;
- prompt hygiene validator;
- explicit report of loaded skills/tools;
- final task workspace tree;
- answer/outcome audit event.

## What To Copy Into BitGN-PI

Good inheritance:

- one narrow automation command for session-smoke/session runs;
- deterministic config overrides;
- machine-readable output/report artifacts;
- debug surface for final prompt/tool context;
- explicit health command for auth/profile/runtime state.

Bad inheritance:

- dragging interactive terminal concepts into benchmark agents;
- exposing local shell/file tools just because Codex CLI does;
- mixing user convenience commands with solver-facing task tools;
- treating `codex` subcommands as the stable architecture.

For this project, `src/pi_harness/cli.ts` should stay a harness control plane. The solver should see native BitGN task tools, not a copied CLI surface.
