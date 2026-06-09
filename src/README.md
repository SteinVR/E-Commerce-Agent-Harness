# src/

## Script Graph
```text
pi_harness/cli.ts
├── pi_harness/session_scheduler.ts
├── pi_harness/trial_lifecycle.ts
├── pi_harness/outcome_report.ts
├── pi_harness/session_runner.ts
│   ├── pi_extensions/bitgn_trial_tools/tools.ts -> pi_harness/bitgn_proxy_client.ts
│   ├── pi_extensions/harness_skills/tools.ts -> pi_harness/skill_registry.ts
│   ├── pi_extensions/todo/tools.ts
│   ├── pi_harness/prompt_builder.ts
│   └── pi_harness/runtime_workspace.ts -> runtime_template/
├── pi_harness/profile_rotation.ts
├── pi_harness/audit_log.ts -> shared/fs.ts
└── bitgn_proxy/server.py -> bitgn ConnectRPC packages
```

## Scripts
- `bitgn_proxy/` -- hidden Python JSONL proxy for HarnessService and ECOM runtime RPCs.
- `pi_harness/` -- TypeScript CLI, session scheduler, trial lifecycle guards, profile management, Pi session runner, audit validation, and orchestration.
- `pi_extensions/` -- native Pi custom tools for BitGN trial operations, harness skill loading, and internal todo state.
- `runtime_template/` -- per-trial workspace baseline; local AGENTS.md is an empty placeholder and skills are harness-owned.
- `pi_harness/skills/` -- harness-owned skill bodies loaded through `load_skill`.
- `shared/` -- filesystem and runtime logging helpers.
