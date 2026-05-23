# Agent Loop Core

## Зона ответственности

Этот файл описывает внутренний агентный цикл Codex Harness: как user turn превращается в model request, tool execution, next turn input and completion.

Кодовая зона upstream:

```text
codex-rs/core/src/session/
codex-rs/core/src/codex_thread.rs
codex-rs/core/src/client.rs
codex-rs/core/src/client_common.rs
codex-rs/core/src/event_mapping.rs
codex-rs/core/src/turn_*.rs
codex-rs/protocol/src/protocol.rs
codex-rs/docs/protocol_v1.md
```

## Core Objects

| Object | Responsibility |
|--------|----------------|
| `CodexThread` | Public-ish facade around a loaded Codex session. Accepts ops, exposes status, shutdown, telemetry, steering, config snapshots. |
| `Session` | Loaded runtime state: config, services, model/client state, context managers, MCP/skills state, rollout, cancellation, active turn. |
| `TurnContext` | Per-turn effective settings and contextual input: cwd, sandbox/permissions, model, instructions, skills/apps/plugins, network context. |
| `ModelClient` | Boundary to upstream model/provider path. |
| `RolloutRecorder` / thread store | Persistence of turn items, metadata, resume/fork material. |
| `AgentStatus` | Derived lifecycle state exposed to clients: waiting/running/interrupted/done/error/shutdown/not found. |

## Loop Shape

The core loop is easier to reason about as a state machine:

```text
Idle loaded thread
  |
  | Op::UserTurn / turn/start
  v
Build turn context
  |
  | model, cwd, permissions, tools, AGENTS.md, skills, plugins
  v
Send model request
  |
  | streamed response items
  v
Map response items to protocol events and work items
  |
  +-- agent message/reasoning -> emit/store
  +-- tool call/shell/patch -> approval/sandbox/tool execution
  +-- no work left -> complete turn
  |
  | tool output exists
  v
Feed output back into next model request
  |
  | repeat until terminal condition
  v
TurnComplete / Error / Interrupted / Approval blocked
```

Upstream protocol docs describe this as a `Task` made of multiple `Turn`s. Current app-server docs expose `Thread -> Turn -> Item`. The practical behavior is the same: one user request may require several model/tool cycles before completion.

## Submission And Event Queues

Codex uses an async SQ/EQ mental model:

- **Submission Queue**: UI/client to core. Examples: user turn, interrupt, approval answer, user-input answer, settings update.
- **Event Queue**: core to UI/client. Examples: turn started, item started/completed, agent message delta, exec started/stopped, approval request, error, warning, turn complete.

This design matters because it keeps the core independent from any one interface. TUI can render events, exec can stream JSONL, app-server can forward JSON-RPC notifications, and all of them can drive the same state model.

## Turn Context Construction

Before the model sees anything, core resolves an effective per-turn context:

- current `cwd` and workspace roots;
- active model/provider/service tier/reasoning effort;
- approval and permission profile;
- filesystem/network sandbox policy;
- available built-in tools and dynamic tools;
- MCP tools/resources, apps/connectors, plugins;
- skill metadata and explicit/implicit skill selections;
- AGENTS.md and user/developer/environment instructions;
- feature flags and collaboration mode.

The important part: this context is resolved once per turn and then used as the contract for that turn. If config changes mid-thread, it affects future turns through explicit update/reload paths.

## Model Interaction

The model receives structured input, not just a text blob. The core maps accumulated thread items plus current user input and context into model-compatible request items.

The model may stream:

- reasoning items;
- assistant message deltas;
- shell command requests;
- apply-patch/file-change requests;
- MCP/dynamic tool calls;
- image/web/search related actions;
- requests for user input or permission.

Core maps those back into protocol events and persists them as turn items where appropriate.

## Tool Feedback Loop

Tool calls are not terminal by themselves. A typical cycle:

1. Model asks to run a command or call a tool.
2. Core checks policy and asks approval if required.
3. Execution layer runs the action under the configured constraints.
4. Output is normalized/truncated.
5. Output becomes model-visible input.
6. Model continues or completes.

This is the core harness behavior. It is the part BitGN-PI needs most: a controlled loop where every side effect has a typed path and every result is fed back through the same state machine.

## Termination Conditions

A turn/task ends when one of these happens:

- model completes and there is no further output to feed into another model cycle;
- user/client interrupts the active turn;
- an approval is required and the runtime waits for it;
- a fatal provider/runtime error occurs;
- session is reconfigured in a way that aborts active execution;
- client shutdown cancels the loop.

For benchmark harnesses, a hidden extra condition usually exists: the domain-specific answer/finalization tool. In BitGN-PI, `answer` must be the only successful trial completion path.

## Multi-Agent And Review

Recent Codex includes subagent/review/collaboration surfaces in `core/src/agent`, `session/multi_agents.rs`, `session/review.rs` and protocol event variants such as collaboration spawn/interaction events.

For BitGN-PI this is not a first inheritance target. The safe inheritance target is narrower:

- one task thread per trial;
- no uncontrolled subagent access to task data;
- optional review only after side effects and answer state are captured.

## Failure Boundaries

Strong harness behavior requires failures to be typed:

| Failure | Correct boundary |
|---------|------------------|
| model/provider error | core/session error event plus retry policy above core |
| tool schema error | tool call error returned to model and audit |
| sandbox denial | exec/tool event with denied reason |
| approval missing | explicit pending approval/request event |
| context build failure | turn start failure, not a half-started model run |
| persistence failure | warning or fatal depending on whether resume/audit is required |

BitGN-PI already has similar concerns in `audit_validator.ts`, `profile_rotation.ts`, watchdog/retry and outcome gate logic. The missing bar is to keep all of them unified around the turn/trial lifecycle, not as ad hoc checks after the fact.

