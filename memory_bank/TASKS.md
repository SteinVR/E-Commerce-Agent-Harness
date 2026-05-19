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
- [x] [W1C] Implement Python BitGN proxy for HarnessService and PCM runtime operations.
- [x] [W1D] Implement Pi native trial tools, internal todo extension, and agent-visible tool isolation.
- [x] [W1E] Create native-tool runtime template with inherited AGENTS.md baseline, inherited `verification` skill, and explicit user prompt assembly.
- [x] [W1F] Implement Pi harness session runner and CLI orchestration for `benchmark`, `playground`, `session`, and `submit`.
- [x] [W1G] Verify authenticated-profile Pi model session startup, prompt assembly, and skill-loading proof in runtime logs.
- [x] [W1H] Run a single `bitgn/pac1-dev` playground smoke test through Pi native tools.

**Wave DoD:**
- [x] A Pi agent can complete at least one `bitgn/pac1-dev` playground task without an agent-visible `bitgn` CLI command.
- [x] The Pi harness exposes working `benchmark`, `playground`, `session`, and `submit` entrypoints that bind profile selection, trial lifecycle, per-trial workspace creation, Pi session startup, and logs.
- [x] The agent runtime loads the single-file inherited AGENTS.md behavioral baseline, adapted to native tools, the inherited `verification` skill, and the assembled user prompt.
- [x] Runtime logs prove prompt assembly and skill registration/loading for the trial agent.
- [x] The trial agent's task-data interface exposes only native BitGN trial tools plus todo; local shell/file tools are not available for BitGN task data access.
- [x] Trial logs include prompt, tool calls, answer, score detail, and errors.
- [x] Five ChatGPT/Codex profile directories can independently reach OAuth auth phase.
- [x] At least one authenticated profile completes a real Pi `openai-codex` model-session startup using project-local auth storage.
- [x] Python environment support is verified for proxy/orchestration/test code; any solver-facing scratch Python must be promoted from backlog and isolated before use.

### Wave 2: Main Harness Robustness and Throughput

- [x] [W2A] Add multi-profile rotation and profile grouping on top of the initial five-profile auth layer.
- [x] [W2B] Add mid-trial watchdog and retry/re-dispatch behavior.
- [x] [W2C] Add score/log dashboards or compact reports.

**Wave DoD:**
- [x] Quota/auth/stall failures are detected and classified.
- [x] Re-dispatch avoids burning retry budget where the external contract allows it.
- [x] Parallel dev runs are observable and reproducible.

### Wave 3: Dev Score Acceptance Loop

- [ ] [W3A] Run full `bitgn/pac1-dev` session baseline.
- [ ] [W3B] Analyze failures by task template and failure mode.
- [ ] [W3C] Apply minimal AGENTS.md/skill/tooling corrections.
- [ ] [W3D] Repeat dev sessions until score is `>40/43`.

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
