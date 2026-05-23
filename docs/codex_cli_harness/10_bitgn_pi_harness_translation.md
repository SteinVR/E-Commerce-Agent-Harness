# BitGN-PI Harness Translation

## Зона ответственности

Этот файл фиксирует практические выводы из Codex CLI Harness для текущего BitGN-PI. Это не upstream-факт, а проектная интерпретация.

Связанные локальные документы:

- [../../memory_bank/ARCHITECTURE.md](../../memory_bank/ARCHITECTURE.md)
- [../../src/pi_harness/README.md](../../src/pi_harness/README.md)
- [../pi_agents/README.md](../pi_agents/README.md)

## What To Inherit

### 1. Harness Core, Not CLI Shape

Codex CLI is just one surface. The useful thing is the core loop:

```text
task input -> context build -> model call -> tool execution -> event/audit -> next model call -> finalization
```

BitGN-PI should optimize this loop for BitGN tasks instead of recreating Codex terminal behavior.

### 2. Thread/Turn/Item Mental Model

Use a similar vocabulary:

| Codex | BitGN-PI |
|-------|----------|
| Thread | session run or trial conversation |
| Turn | one model interaction segment |
| Item | prompt/tool/answer/error/audit event |
| Rollout | runtime log bundle |
| Tool call | native task tool call |

Current `logs/runtime/*/audit.jsonl` should be treated as the project rollout stream.

### 3. Context Assembly As Code

Prompt/context assembly should be centralized and testable. Current `prompt_builder.ts` is the right owner.

Do:

- store final prompt snapshot;
- test forbidden terms;
- keep task-plane wording;
- make available tool/skill list explicit;
- keep profile/proxy/transport mechanics out of solver prompt.

### 4. Structured Tools

Codex mediates side effects through typed tools and sandbox/approval. BitGN-PI should do the same with native task tools:

- `context`;
- `tree`, `list`, `read`, `search`, `find`;
- `write`, `delete`, `mkdir`, `move`;
- `answer`;
- internal todo.

No shell-visible `bitgn` command should be the solver path.

### 5. Runtime-Enforced Gates

Procedural rules must run in code:

- outcome-before-mutation;
- final answer consistency;
- mutation path permissions;
- answer as only success completion path;
- submit blocked on dirty/incomplete audit.

Prompt text can explain a rule, but it is not the rule.

### 6. Lazy Harness-Owned Skills

Codex skills are prompt/context modules with discovery and selective loading. BitGN-PI should keep skills:

- outside task data;
- available by manifest;
- loaded lazily;
- recorded in audit;
- small and competition-relevant.

### 7. Machine-Readable Observability

Codex app-server/exec/rollout show the same lesson: automation needs structured state.

BitGN-PI should keep expanding:

- audit JSONL;
- session report JSON;
- profile health report;
- prompt/tool context snapshots;
- validation summaries;
- score/error classification.

## What Not To Inherit Blindly

### Do Not Expose General Shell To Solver

Codex is a coding agent for local repos, so shell/apply_patch are central. BitGN-PI is a competition harness with task workspace tools. General shell would reintroduce local-vs-task confusion and bypass audit gates.

### Do Not Copy App/Plugin Breadth Into Trials

Apps, connectors, plugin marketplaces and broad MCP access are useful in general Codex. They are mostly harmful inside isolated BitGN trials unless wrapped as native task tools.

### Do Not Treat Profiles As Parallelism

Codex auth/config profiles are identities/settings. BitGN-PI architecture has already decided session concurrency is independent of profile count. Keep that:

- one healthy primary profile can run multiple sessions;
- standby profiles are failover;
- profile count must not cap normal parallelism.

### Do Not Leak Transport Mechanics

Codex can show local sandbox/cwd details because its user is working locally. BitGN-PI solver should see a task workspace. It should not reason about BitGN API, Python proxy, local/remote mismatch, OAuth profile directories or benchmark transport.

### Do Not Overfit To Current Upstream Internals

Codex upstream changes quickly. Copy stable architectural patterns, not private module names as project dependencies.

## Current BitGN-PI Alignment

Already aligned:

- separate task plane and harness plane in architecture;
- `session_runner.ts` orchestrates per-trial sessions;
- `prompt_builder.ts` owns prompt assembly;
- native task tools exist under `src/pi_extensions/bitgn_trial_tools`;
- audit log and validator exist;
- runtime template isolates AGENTS.md context;
- profile health/failover concepts exist.

Wave 3 status in Memory Bank:

- W3A Native Environment prompt layer is complete;
- W3C procedural gates are complete;
- W3B harness-owned skills remains planned;
- W3D session parallelism independent of profile count remains planned;
- W3E integration smokes remains planned.

## Suggested Documentation Ownership

After this documentation lands, keep ownership split:

| Area | Canonical local doc |
|------|---------------------|
| Upstream Codex CLI architecture | `docs/codex_cli_harness/` |
| Pi Coding Agent docs | `docs/pi_agents/` |
| BitGN-PI architecture decisions | `memory_bank/ARCHITECTURE.md` |
| Harness module map | `src/pi_harness/README.md` |
| Frozen task contracts | `memory_bank/specs/SPEC_*.md` |
| Working task findings | `memory_bank/tasks/*.md` |

Do not let this folder become the project spec. It is a reference map used to make better harness decisions.

## Design Test

When changing BitGN-PI, ask:

1. Is this a task-plane capability or harness-plane capability?
2. Does the solver need to know it exists?
3. Is there exactly one execution path for the side effect?
4. Is that path audited?
5. Can failure be classified without reading human transcript?
6. Does prompt wording match actual tool behavior?
7. Would Codex-style thread/turn/item events make this easier to debug?

If the answer is weak, the design probably needs another pass before implementation.
