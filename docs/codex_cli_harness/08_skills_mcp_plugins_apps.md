# Skills, MCP, Plugins And Apps

## Зона ответственности

Этот файл описывает capability layer Codex Harness: skills, MCP servers, apps/connectors, plugins and dynamic tool discovery.

Кодовая зона upstream:

```text
codex-rs/core/src/skills.rs
codex-rs/skills/src/lib.rs
codex-rs/core-skills/
codex-rs/core-plugins/
codex-rs/plugin/
codex-rs/core/src/mcp*.rs
codex-rs/mcp-server/
codex-rs/rmcp-client/
codex-rs/connectors/
codex-rs/tools/src/dynamic_tool.rs
docs/skills.md
```

## Capability Types

| Capability | What it is | Harness responsibility |
|------------|------------|------------------------|
| Skill | Markdown instructions plus optional resources/scripts. | Discover, summarize, load on demand, inject safely. |
| MCP server | External tool/resource provider using MCP protocol. | Configure, connect, list tools/resources, call tools, handle auth/errors. |
| App/connector | Integration surfaced to Codex clients. | Advertise/select, ensure auth/access, constrain exposure. |
| Plugin | Bundle that can include skills, hooks, apps and MCP config. | Install/list/read/uninstall, apply policy, expose bundled capabilities. |
| Dynamic tool | Tool supplied by app-server/client at runtime. | Validate schema, defer loading, call through correct boundary. |

## Skills

Skills are best understood as prompt/context modules, not executable plugins by default.

Good skill behavior:

- short discovery metadata;
- body loaded only when selected or clearly relevant;
- resources/scripts resolved from skill directory;
- deterministic loading audit;
- no task-data access through skill file reads;
- no global preloading of unrelated skills.

For BitGN-PI, this maps to W3B: harness-owned skills with manifest/lazy loading and loader audit. The solver should know that a skill exists, but should not browse project-local skill files as if they were task files.

## MCP

MCP is a protocol for external tools/resources. Codex has both client and server pieces:

- as an MCP client, Codex can call configured server tools/resources;
- as an MCP server, Codex can expose Codex capabilities to another client.

MCP is powerful and dangerous in benchmark settings:

- it can create hidden data channels;
- tool auth/errors become another failure class;
- resource reads can blur task plane vs harness plane;
- app-server clients may expose different capabilities from terminal runs.

BitGN-PI should only use MCP-like patterns when the tool is native to the competition environment and included in audit.

## Plugins

Plugins package capabilities and marketplace metadata. Recent upstream has active development around plugin install/read/list/uninstall, remote marketplaces and bundled skills/hooks/apps/MCP servers.

Plugin architecture is useful as inspiration for packaging, but too broad for the BitGN solver plane. The safe subset:

- manifest for harness-owned skills/tools;
- versioned bundle identity;
- explicit enabled/disabled state;
- no remote marketplace behavior inside trial runs;
- no automatic install during benchmark execution.

## Apps And Connectors

Apps/connectors represent external services. They make sense for general Codex users but are usually noise for competition harnesses.

BitGN-PI rule:

- if a connector is not necessary for solving a BitGN task, do not show it to the solver;
- if a connector is necessary, wrap it as a native task tool with audit and stable semantics;
- do not let the model choose arbitrary external apps during a trial.

## Dynamic Tools

App-server can accept dynamic tool specs. This is valuable for embedding Codex in richer clients: the client can provide domain-specific tools without recompiling core.

The design lesson for BitGN-PI:

- dynamic tool schemas must be strict;
- deferred loading can keep prompt small;
- tool availability should be per-session/per-trial;
- dynamic tools must be recorded in prompt/audit snapshots.

## Hooks

Upstream plugin/hook infrastructure is relevant because Codex treats lifecycle behavior as runtime-configurable. Hooks can run around session/turn lifecycle depending on config and managed requirements.

For BitGN-PI, procedural gates are more important than flexible hooks:

- outcome-before-mutation;
- final answer consistency;
- audit validation before submit;
- profile failover classification.

These should be implemented as deterministic harness gates first. General hook extensibility can come later, if it does not weaken the competition contract.

## Capability Exposure Rules

Use this checklist before exposing any capability to a solver:

- Is it necessary for the task?
- Is the tool name/description task-native?
- Is the schema strict and minimal?
- Is every call audited?
- Does it bypass task workspace isolation?
- Can it leak harness secrets or upstream project files?
- Can failure be classified separately from solver failure?
- Can it be disabled per run?

If any answer is weak, keep the capability in harness plane.

