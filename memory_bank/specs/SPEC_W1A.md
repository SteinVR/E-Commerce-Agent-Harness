# SPEC: W1A - Architecture and Delivery Boundaries

**Wave:** 1 | **Depends on:** - | **Blocks:** W1B, W1C, W1D

## Goal

Define the initial architecture for a Pi Coding Agent based BitGN dev harness. Freeze the first delivery boundary: reproduce the inherited BitGN agent behavior through native Pi tools and target `>40/43` on `bitgn/pac1-dev`.

## Pipeline

1. Preserve the user's initial project formulation verbatim in `memory_bank/ARCHITECTURE.md`.
2. Define the product form factor, success target, non-goals, and stack decisions.
3. Define the native BitGN trial tool surface exposed to the Pi agent.
4. Define the initial component split between TypeScript Pi harness code and Python BitGN proxy code.
5. Update the project task board and state to point to the first implementation wave.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Native Trial Tool Surface | `memory_bank/ARCHITECTURE.md` | W1A |

## Ready Interfaces

The first implementation wave builds against this agent-visible tool surface:

```text
context() -> runtime context
tree(root="/", level=2) -> remote tree
list(path="/") -> remote directory entries
read(path, number=false, start_line=0, end_line=0) -> remote file content
search(pattern, root="/", limit=20) -> remote search matches
find(root="/", name="", type="all", limit=20) -> remote paths
write(path, content) -> ok
delete(path) -> ok
mkdir(path) -> ok
move(from, to) -> ok
answer(message, outcome, refs) -> submitted
```

The agent must not use an agent-visible shell command or CLI wrapper to call BitGN runtime operations.

## Typecheck Automation

- **Command:** N/A for W1A.
- **Scope:** Documentation and Memory Bank artifacts only.
- **Gate:** W1A completes when the Memory Bank artifacts are internally consistent and self-reviewed.

## Frozen Decisions

| Decision | Value |
|----------|-------|
| Pi base | `@earendil-works/pi-coding-agent` |
| First benchmark target | `bitgn/pac1-dev` |
| Score target | `>40/43` |
| Inherited prompt baseline | Use old AGENTS.md as one file first; only rewrite CLI tool references to native tools |
| Inherited skill baseline | Use old `verification` skill whole first |
| Agent-visible BitGN access | Native Pi custom tools, no `bitgn` shell command |
| Initial BitGN RPC implementation | Python proxy using existing BitGN Python packages |
| Branch layout | Keep current git layout as-is |
| Dependency installation | Approved |

## Output

- `memory_bank/ARCHITECTURE.md`
- `memory_bank/TASKS.md`
- `memory_bank/STATE.md`
- `memory_bank/specs/SPEC_W1A.md`
- `memory_bank/tasks/W1A.md`

## Definition of Done

- [x] Original user intent preserved verbatim in architecture.
- [x] Native tool surface defined without agent-visible CLI wrapper.
- [x] Dev benchmark target and score criterion defined.
- [x] First implementation wave defined.
- [x] Branch-layout exception captured.
- [x] Self-review completed.

---

> This spec is frozen after W1A completion. Future implementation specs should not rewrite W1A decisions without explicit approval.
