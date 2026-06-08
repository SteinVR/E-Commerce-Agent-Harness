# Logs

Canonical lookup starts in `logs/runs/`.

```text
logs/
  runs/<run-id>/
    manifest.json
    summary.json
    outcomes.tsv
    scheduler.jsonl
    blockers.json
    tasks/<task-id>/
      task-summary.json
      attempt-<n>/
        audit.jsonl -> ../../../../../runtime/.../audit.jsonl
        trace.slim.jsonl
        artifact-links.json
        pi_session_state.json -> ../../../../../runtime/.../pi_session_state_<task>.json
        workspace_before.json -> ../../../../../runtime/.../workspace_snapshot_<task>.json
        workspace_after.json -> ../../../../../runtime/.../workspace_after_<task>.json
      recovery-<n>/
        audit.jsonl -> ../../../../../runtime/.../audit.jsonl
        trace.slim.jsonl
        artifact-links.json
  runtime/<attempt-label>/
    audit.jsonl
    pi_session_state_<task>.json
    workspace_snapshot_<task>.json
    workspace_after_<task>.json
  sessions/
    <run-id>.json
    <run-id>.tsv
```

- Use `logs/runs/<run-id>/manifest.json` to navigate a run.
- Use `logs/runs/<run-id>/tasks/<task-id>/task-summary.json` to debug one task.
- Use `trace.slim.jsonl` first for quick diagnostics, then follow `audit.jsonl` when full event detail is needed.
- `blockers.json` is based on the original report blockers and includes `final_status` / `post_run_recovered` when later recovery logs exist.
- `recovery-<n>/` entries are post-run recovery attempts discovered from `logs/runtime/*_recovery_<run-id>_<task-id>_*`.
- `logs/runtime/` remains the raw per-attempt artifact store.
- `logs/sessions/` remains the legacy flat report location for compatibility.
