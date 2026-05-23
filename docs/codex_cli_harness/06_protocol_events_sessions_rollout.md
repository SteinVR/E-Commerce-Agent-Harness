# Protocol, Events, Sessions And Rollout

## Зона ответственности

Этот файл описывает wire/data boundary Codex Harness: submissions, events, thread/turn/item model, session persistence and rollout artifacts.

Кодовая зона upstream:

```text
codex-rs/protocol/src/protocol.rs
codex-rs/protocol/README.md
codex-rs/docs/protocol_v1.md
codex-rs/core/src/event_mapping.rs
codex-rs/core/src/rollout.rs
codex-rs/thread-store/
codex-rs/rollout/
codex-rs/rollout-trace/
codex-rs/app-server/README.md
```

## Why Protocol Is Separate

`codex-protocol` defines shared data types for Codex clients and core. Its README explicitly frames it as types for communication between core/TUI and external app-server surfaces, with minimal dependencies and without material business logic.

That is the right boundary:

- protocol types are stable-ish integration contracts;
- core logic can evolve behind them;
- UI clients can render events without importing core;
- app-server can expose JSON-RPC without duplicating business state.

## Submission Queue

Submissions are client-to-core requests. Examples from upstream protocol include:

- user turn;
- interrupt;
- exec approval answer;
- request-user-input answer;
- session/thread configuration changes;
- steering input into an active turn;
- review/compact-related operations through higher-level surfaces.

Each submission has an id so events can be correlated back to the initiating request.

## Event Queue

Events are core-to-client notifications. Important classes:

| Event class | Purpose |
|-------------|---------|
| Turn lifecycle | `TurnStarted`, `TurnComplete`, `TurnAborted`, error/warning. |
| Agent output | message deltas, final agent message, reasoning items. |
| Tool lifecycle | item started/completed, exec begin/stop, MCP/tool call events. |
| Approval/input | approval request, user input request, permission request. |
| Diff/file change | file mutation begin/end/diff events. |
| Status | agent status, token usage, thread status changes in app-server. |
| Collaboration | subagent spawn/interaction events where enabled. |

For BitGN-PI, event discipline should map to audit discipline. If an action matters for task validity, it must have a structured audit event.

## Thread, Turn, Item

Current app-server docs expose:

- **Thread**: conversation/work stream, persisted and resumable.
- **Turn**: one user-driven interaction.
- **Item**: persisted unit inside a turn: user message, reasoning, shell command, file edit, tool call, assistant message.

Older protocol docs use:

- **Codex**: local core engine;
- **Session**: current configuration/state;
- **Task**: active execution in response to user input;
- **Turn**: one model request plus execution of returned work.

Use the app-server vocabulary for new docs and the older vocabulary only when reading `protocol_v1.md` or core internals.

## Rollout Persistence

Rollout/session persistence serves several functions:

- resume previous sessions;
- fork sessions;
- list/archive threads;
- reconstruct token usage;
- debug prompt/tool behavior;
- support app-server clients that need history;
- enable post-mortem analysis.

For benchmark harnesses, persistence is not optional. A trial that fails without enough structured history is not diagnosable.

## Event Mapping

The model/provider stream is not identical to client events. Core must map:

```text
provider response item
  -> internal turn item
  -> protocol event(s)
  -> persisted rollout item(s)
  -> UI/app-server/audit output
```

This mapping is a common source of subtle bugs. Example: if a tool call is persisted but no corresponding completion event is emitted, UI and audit can disagree about whether the tool is still running.

## Status Model

Upstream protocol exposes `AgentStatus` variants such as:

- waiting for initialization;
- running;
- interrupted;
- done;
- error;
- shutdown;
- not found.

Status should be derived from events/state, not hand-written by each UI. In BitGN-PI, trial status should similarly be derived from lifecycle events:

- trial started;
- workspace prepared;
- prompt/session started;
- tool calls observed;
- answer submitted;
- trial ended/scored;
- retry/failover classified.

## JSONL And Machine Output

Codex supports machine-friendly paths: non-interactive mode output, app-server JSON-RPC notifications, generated schemas. This is not just convenience. It lets external harnesses consume Codex deterministically.

BitGN-PI should keep:

- `audit.jsonl` as append-only event stream;
- `report.json`/session summaries as compact status;
- raw prompt/tool artifacts where needed;
- validators that read audit rather than console text.

## Protocol Design Rules For BitGN-PI

- Every trial has one canonical lifecycle id/run id.
- Every tool call has start/end/error records.
- Every answer attempt is explicit and finalization-aware.
- Every retry/failover carries cause classification.
- Prompt/context snapshot is stored before model execution.
- Audit validator reads structured events, not human prose.
- Human-readable summaries are generated from structured state, not the reverse.

The upstream lesson is simple: once clients and automation exist, event protocol becomes architecture.

