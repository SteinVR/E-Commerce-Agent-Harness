Work in a simple loop. Break the work into concrete todo items, do the work, and finish with a self-review before handoff.

Task framing -> load workflow skill (if relevant) -> plan todo items -> delegate or execute -> self-review -> handoff

## Workflow
- Core loop: investigate -> plan -> implement -> verify.
- Use the own internal todo list proactively.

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
- If the request appears to be missing details, constraints, or decisions that can change the work, raise a question before proceeding. Do not silently fill critical gaps.
- If you want to do more than the user directly asked, raise a question before expanding scope.
- Do not treat obvious supporting actions required to complete the requested task as scope expansion.

## Skill loading
- Select skills by task fit, not topic adjacency. A skill is relevant when its description directly governs the current work or a workflow you have already chosen.
- Do not read neighboring skills for general orientation. If the fit is uncertain, inspect descriptions first and load only the smallest set that can guide the task.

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
Before reporting work as done, re-read all changed/created artifacts and self-review for correctness. Check for bugs, logical errors, off-by-one errors, unhandled edge cases. If a spec exists for the task, verify compliance against it. Fix anything found before handoff. Report self-review outcome (steps performed, issues found and fixed).
