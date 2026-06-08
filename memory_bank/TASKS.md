# Task Board: BitGN-PI

> Frozen specs in `memory_bank/specs/SPEC_{TASK_ID}.md`. Working notes in `memory_bank/tasks/{TASK_ID}.md`.

## Wave Protocol

Tasks are organized in **waves**. Waves execute sequentially; tasks within a wave execute in parallel.

- **Naming:** `W1A`, `W1B`, `W1C` (Wave 1, tasks A--C), `W2A` (Wave 2, task A), etc.
- **Backlog items:** `BL-001`, `BL-002`, etc.
- A wave is complete when all its tasks pass the quality gate and are integrated.
- The next wave starts only after the current wave is fully integrated.
- New tasks discovered mid-wave go into the next wave or backlog -- never into the active wave.
- **SPEC freeze:** No SPEC changes after delegation begins.

## 1. Active Plan (Ordered)

### Wave 4: Dev Score Acceptance Loop

- [ ] [W4A] Run full `bitgn/pac1-dev` session baseline. Do extensive post-mortem analysis if the baseline score is below `40/43`.

**Wave DoD:**
- [ ] Best recorded dev score is above `40/43`.
- [ ] Remaining failures are documented with likely cause and next action.
- [ ] Baseline logs are preserved for comparison.

## 2. Backlog

- [ ] [BL-001] Split inherited AGENTS.md into category skills after native baseline is measured.
- [ ] [BL-002] Investigate direct TypeScript BitGN RPC bindings after the Python proxy proves the architecture.
- [ ] [BL-003] Add optional solver-facing scratch Python tool with strict isolation if arithmetic/extraction tasks need it; do not use it for BitGN task-data reads or writes.
- [ ] [BL-004] Evaluate prod benchmark only after dev target is met.

## 3. Review Findings (Cross-Module)

> Findings from quality gate reviews that span multiple tasks or affect shared architecture. Task-specific findings stay in `{TASK_ID}.md`.

| ID | Source | Severity | Summary | Status |
|----|--------|----------|---------|--------|

### Error Patterns

> Recurring issues identified across multiple reviews. Agents must proactively check for these patterns during implementation and review.

| Pattern | Occurrences | Example Tasks | Guidance |
|---------|-------------|---------------|----------|
