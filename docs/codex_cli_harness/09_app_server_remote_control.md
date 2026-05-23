# App-Server And Remote Control

## Зона ответственности

Этот файл описывает automation-facing Codex surfaces: app-server JSON-RPC API, in-process app-server client, daemon and remote-control lifecycle.

Кодовая зона upstream:

```text
codex-rs/app-server/
codex-rs/app-server-client/
codex-rs/app-server-daemon/
codex-rs/app-server-protocol/
codex-rs/app-server-transport/
codex-rs/cli/src/remote_control_cmd.rs
```

## App-Server Purpose

`codex app-server` powers rich clients such as IDE/desktop integrations. It exposes Codex through a JSON-RPC style API rather than a terminal UI.

Core primitives:

- **Thread**: conversation/work stream.
- **Turn**: user input and model execution episode.
- **Item**: persisted user/agent/tool/file event inside a turn.

This is the clearest upstream example of Codex as a harness rather than a CLI.

## Transport

Observed upstream transports:

- stdio JSONL;
- websocket;
- Unix socket websocket upgrade;
- off/no listener;
- in-process typed channels through `app-server-client` for internal CLI surfaces.

The app-server README notes bounded queues and overload behavior. This matters: automation APIs must have backpressure, not unbounded event buffers.

## Lifecycle

App-server flow:

1. Client opens transport.
2. Client sends `initialize`.
3. Client sends `initialized` notification.
4. Client starts/resumes/forks a thread.
5. Client starts a turn.
6. Server streams notifications for turn/items/tool progress.
7. Turn completes, errors or is interrupted.

Clients can also list/read/archive threads, update settings, compact, run commands, read/write files, list models, list skills/hooks/apps/plugins and manage MCP servers depending on capabilities.

## API Surface

Important method groups:

| Group | Examples | Role |
|-------|----------|------|
| Thread | `thread/start`, `thread/resume`, `thread/fork`, `thread/list`, `thread/archive` | Session lifecycle and persistence. |
| Turn | `turn/start`, `turn/interrupt`, `turn/steer` | Active agent execution. |
| Items/events | `item/started`, `item/completed`, deltas | Streaming observability. |
| Exec/process/fs | `command/exec`, `process/spawn`, `fs/readFile`, `fs/writeFile` | Client/runtime utilities. |
| Models/config | `model/list`, `config/read`, `config/batchWrite` | Runtime configuration and discovery. |
| Skills/plugins/apps | `skills/list`, `plugin/list`, `app/list` | Capability discovery. |
| MCP | `mcpServerStatus/list`, `mcpServer/tool/call`, `mcpServer/resource/read` | External tools/resources. |
| Remote control | `remoteControl/enable`, status notifications | Remote app control. |

## In-Process Client

`codex-app-server-client` lets TUI/exec use app-server semantics without a process boundary:

- typed channels instead of JSON at the hot path;
- app-server request/response envelope preserved;
- bounded queues;
- graceful shutdown;
- startup identity passed explicitly.

This is a strong design point. It avoids two divergent runtimes: "terminal Codex" and "app-server Codex". Both can share the same lifecycle semantics.

## Daemon

`codex-app-server-daemon` manages remote app-server lifecycle for Unix-like environments:

- start/restart/stop;
- enable/disable remote control;
- bootstrap managed standalone install;
- pidfile and lock based state;
- JSON-only command output for automation;
- state under `CODEX_HOME/app-server-daemon/`.

This layer is not agent intelligence. It is operational control around the agent runtime.

## Remote Control

Remote control is a way to expose a local/remote Codex runtime to another client. It should be treated as an operations plane:

- enrollment/status belongs outside model context;
- remote-control state must not leak into task prompt unless directly relevant;
- failures should be lifecycle errors, not solver errors.

## BitGN-PI Translation

BitGN-PI does not need Codex app-server itself. It needs the same API discipline:

- a control-plane CLI/API can start sessions and stream status;
- solver-facing tools remain narrow and task-native;
- every session has lifecycle events;
- queue/backpressure/parallelism are explicit;
- reports are machine-readable;
- debug artifacts are tied to session ids.

If BitGN-PI later grows a dashboard or external runner, copy the thread/turn/item vocabulary before inventing a one-off event schema.

