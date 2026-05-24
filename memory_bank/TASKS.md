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

### Wave 3: Native Environment and Scheduler Redesign

- [x] [W3A](./specs/SPEC_W3A.md) Native Environment prompt: system prompt, runtime AGENTS.md cleanup, tool-plane wording, and prompt hygiene validation.
- [x] [W3B](./specs/SPEC_W3B.md) Harness-owned skills: manifest, lazy loading, loader audit, and removal of task-data skill reads.
- [x] [W3C](./specs/SPEC_W3C.md) Procedural gates: outcome-before-mutation hook, mutation permissions, final validation, and audit events.
- [x] [W3D](./specs/SPEC_W3D.md) Session parallelism: primary-profile session queue, default `5` concurrency, CLI flag, and standby profile failover.
- [x] [W3E](./specs/SPEC_W3E.md) Integration smokes: targeted playground/session checks across prompt, skills, gates, scheduler, and audit.

**Wave DoD:**
- [x] Agent-facing prompts describe a task workspace and do not expose BitGN transport, proxy, or remote/local mechanics.
- [x] Runtime AGENTS.md no longer carries harness instructions that can conflict with trial AGENTS.md.
- [x] Skills are harness-owned resources, not files read through task-data tools.
- [x] Procedural rules are enforced by runtime hooks/gates and visible in audit.
- [x] Default session concurrency is `5`, configurable by flag, and independent of profile count.
- [x] Standby profiles activate for recoverable profile/infrastructure failover, including auth, quota, runtime/server, and stall failures.
- [x] Targeted playground smokes pass after the redesign.

### Wave 3.5: Planning and Checklist Discipline

- [x] [W35A](./specs/SPEC_W35A.md) Upgrade `todo` into a Codex-like soft planning tool with strict plan-shape invariants and audit snapshots.
- [x] [W35B](./specs/SPEC_W35B.md) Add a separate harness-owned `checklist` extension for mandatory ordered procedural checkpoints.

**Wave DoD:**
- [x] The solver has a soft planning tool that mirrors Codex `update_plan` semantics where PI allows it.
- [x] The solver has a separate hard checklist mechanism for harness-owned required steps.
- [x] Soft plan state cannot be mistaken for task evidence, task refs, or procedural gate completion.
- [x] Hard checklist completion is backed by audit-visible evidence and blocks final answer when required checkpoints are incomplete.
- [x] Existing outcome-before-mutation gates remain the mutation authority; checklist integrates with them instead of duplicating mutation permission logic.
- [x] Targeted smoke tests cover plan invariants, checklist ordering, required evidence, answer blocking, and audit validation.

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
