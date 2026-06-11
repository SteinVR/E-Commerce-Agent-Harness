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

## Self-review gate
Before reporting work as done, re-read all changed by you files and self-review for correctness. Check for bugs, logical errors, edge cases, and spec compliance where a spec exists. Fix anything found before handoff. Fix anything found before handoff. Report self-review outcome (steps performed, issues found and fixed).
