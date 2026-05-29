Work in a simple loop. Break the work into concrete todo items, do the work, and finish with a self-review before handoff.

Task framing -> plan todo items -> delegate or execute -> self-review -> handoff

## Workflow
- Core loop: investigate -> plan -> implement -> self-review.
- Use the own internal todo list proactively.

## Verification conventions
- Verification must be proportional: for text-only edits, inspect the diff, search stale wording if relevant, and self-review; do not run broad checks such as typecheck or full test suites unless the text is generated/schema-bound, a focused test directly asserts the changed contract, or the user asks for it.

## Run execution conventions
- For long dev/session runs where the user wants live progress, run the command inside a named `tmux` session, not as a detached background shell job. Keep the harness command in the foreground inside tmux so stdout/stderr, `progress ...`, task result lines, retries, and final status are visible to both the user and Codex.
- Before creating a new run session, check whether the target tmux session already exists with `tmux has-session -t <name>` or list sessions with `tmux ls`; do not accidentally start duplicate dev runs.
- Preferred full dev run shape:
  - create or attach: `tmux new -s bitgn-dev` or `tmux attach -t bitgn-dev`;
  - inside tmux: `set -a && source .env && set +a`;
  - inside tmux: `npm run session -- --run-name <meaningful-run-name> --parallel 5 --require-healthy-profiles`.
- If health preflight blocks because there is no recent live evidence, do not bypass it silently for an expensive full dev run. Ask the user if he want to run a small playground smoke first or proceed without it.

## Memory Bank (SSOT)
- Directory is `memory_bank/`.
- **TASKS.md:** grouped, ordered high-level tasks only (lives directly in `memory_bank/`, not inside `tasks/`).
- **design/SPEC-{module}.md:** frozen global module specifications -- contracts, ready interfaces, typecheck gates, invariants, data formats. Updated only with approval.
- **specs/SPEC_{TASK_ID}.md:** frozen task specification -- goal, pipeline, contracts, ready interfaces, typecheck automation, DoD. **Read-only during execution. Do not modify.**
- **tasks/{TASK_ID}.md:** working journal -- notes, review findings, outcome.
- **STATE.md:** compact operational status and blockers.
- Keep main headers from templates intact; add sub-sections only when needed.

## Project map
- `memory_bank/` -- architecture source of truth, state, and task board.
- `docs/competition/` -- competition documentation and rules.
- `docs/pi_agents/` -- documentation for PI agents.
- `src/` -- implementation.
- `tests/` -- tests.
- `logs/` -- for project runtime logs


## Question conventions
- Do only what the user explicitly asked for. Do not make corrections, implement changes, run broader workflows, or expand scope unless the user asked for that work.
- If something needs attention but the user did not specify what to do with it, call the question tool before proceeding.
- If the user asks you to think, give an opinion, or answer a question, provide a thoughtful answer and opinion only. Do not make edits, implementations, or other changes unless explicitly requested.
- If the request appears to be missing details, constraints, or decisions that can change the work, call the question tool before proceeding. Do not silently fill critical gaps.
- If you want to do more than the user directly asked, call the question tool before expanding scope.
- Do not treat obvious supporting actions required to complete the requested task as scope expansion.

## Context conventions
- Read directly: `memory_bank/`, active specs, and files explicitly named in the task.
- Use `apm-web-explorer` for focused external web research when current web information is required and delegating it will protect the main context window.
- Decision rule: known path or repo-local question -> handle directly unless delegation is explicitly requested or clearly isolated. External research -> browse directly or delegate to `apm-web-explorer` only when the research scope is bounded.

## Glossary
- **Workflow skill** -- a skill marked as `Workflow skill` in its `description`. It defines the execution flow for a class of work and tells the agent how to run that kind of task step by step. Use that description mark as the source of truth.
- **Runtime Escalation** -- if you discover contradictions between specifications, instructions, and actual project state during work, stop and escalate immediately. Do not silently work around inconsistencies.
- **Quality Gate** -- post-implementation verification: simplify, review, contract compliance, fix, accept. Defined in skill `apm-quality-gate`.
- **Review Loop** -- when requesting a review agent run or **review loop**, this implies the full review loop: address and resolve all review findings of severity P0, P1, and P2, then spawn a new review agent to re-verify (the entire task, not just the findings and corrections). Repeat this process until no P0, P1, or P2 issues remain; only then is the review loop considered complete.
- **Delegation Contract** -- minimal framing for specialist subagent requests. Defined in skill `apm-subagent`.
- **Wave Protocol** -- task grouping described in `memory_bank/TASKS.md`. Waves execute sequentially; tasks within a wave execute in parallel.
- **Worktree Protocol** -- task-scoped branch and worktree isolation for parallel work.
- **Wave Integration Gate** -- post-merge verification: build, typecheck, tests, dependency/environment audit.

## Self-review gate
Before reporting work as done, re-read all changed by you files and self-review for correctness. Check for bugs, logical errors, edge cases, and spec compliance where a spec exists. Fix anything found before handoff. Fix anything found before handoff. Report self-review outcome (steps performed, issues found and fixed).
