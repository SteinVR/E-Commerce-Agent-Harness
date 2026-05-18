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

### Wave 1: Pi-Native Dev Harness Foundation

- [x] [W1A](./specs/SPEC_W1A.md) Define architecture and delivery boundaries.
- [x] [W1B](./specs/SPEC_W1B.md) Bootstrap TypeScript/Python project environment and five-profile OAuth auth layer.
- [ ] [W1C] Implement Python BitGN proxy for HarnessService and PCM runtime operations.
- [ ] [W1D] Implement Pi native trial tools and internal todo extension.
- [ ] [W1E] Create native-tool runtime template with inherited AGENTS.md baseline and `verification` skill.
- [ ] [W1F] Run a single `bitgn/pac1-dev` playground smoke test through Pi native tools.

**Wave DoD:**
- [ ] A Pi agent can complete at least one `bitgn/pac1-dev` playground task without an agent-visible `bitgn` CLI command.
- [ ] The agent runtime loads the single-file inherited AGENTS.md behavioral baseline, adapted to native tools, and the inherited `verification` skill.
- [ ] Trial logs include prompt, tool calls, answer, score detail, and errors.
- [x] Five ChatGPT/Codex profile directories can independently reach OAuth auth phase.

### Wave 2: Dev Score Loop

- [ ] [W2A] Run full `bitgn/pac1-dev` session baseline.
- [ ] [W2B] Analyze failures by task template and failure mode.
- [ ] [W2C] Apply minimal AGENTS.md/skill/tooling corrections.
- [ ] [W2D] Repeat dev sessions until score is `>40/43`.

**Wave DoD:**
- [ ] Best recorded dev score is above `40/43`.
- [ ] Remaining failures are documented with likely cause and next action.
- [ ] Baseline logs are preserved for comparison.

### Wave 3: Robustness and Throughput

- [ ] [W3A] Add multi-profile rotation and profile grouping on top of the initial five-profile auth layer.
- [ ] [W3B] Add mid-trial watchdog and retry/re-dispatch behavior.
- [ ] [W3C] Add score/log dashboards or compact reports.

**Wave DoD:**
- [ ] Quota/auth/stall failures are detected and classified.
- [ ] Re-dispatch avoids burning retry budget where the external contract allows it.
- [ ] Parallel dev runs are observable and reproducible.

## 2. Backlog

- [ ] [BL-001] Split inherited AGENTS.md into category skills after native baseline is measured.
- [ ] [BL-002] Investigate direct TypeScript BitGN RPC bindings after the Python proxy proves the architecture.
- [ ] [BL-003] Add optional scratch Python tool with strict isolation if arithmetic/extraction tasks need it.
- [ ] [BL-004] Evaluate prod benchmark only after dev target is met.

## 3. Review Findings (Cross-Module)

> Findings from quality gate reviews that span multiple tasks or affect shared architecture. Task-specific findings stay in `{TASK_ID}.md`.

| ID | Source | Severity | Summary | Status |
|----|--------|----------|---------|--------|

### Error Patterns

> Recurring issues identified across multiple reviews. Agents must proactively check for these patterns during implementation and review.

| Pattern | Occurrences | Example Tasks | Guidance |
|---------|-------------|---------------|----------|
