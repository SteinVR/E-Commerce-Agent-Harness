# src/

## Script Graph
```text
pi_harness/cli.ts
├── pi_harness/session_scheduler.ts
├── pi_harness/session_runner.ts
│   ├── pi_extensions/bitgn_trial_tools/tools.ts -> pi_harness/bitgn_proxy_client.ts
│   ├── pi_extensions/todo/tools.ts
│   ├── pi_harness/prompt_builder.ts
│   └── pi_harness/runtime_workspace.ts -> runtime_template/
├── pi_harness/profile_rotation.ts
├── pi_harness/audit_log.ts -> shared/fs.ts
└── bitgn_proxy/server.py -> bitgn ConnectRPC packages
```

## Scripts
- `bitgn_proxy/` -- hidden Python JSONL proxy for HarnessService and PCM runtime RPCs.
- `pi_harness/` -- TypeScript CLI, session scheduler, profile management, Pi session runner, audit validation, and orchestration.
- `pi_extensions/` -- native Pi custom tools for BitGN trial operations and internal todo state.
- `runtime_template/` -- per-trial workspace baseline with task-facing AGENTS.md only; skills are harness-owned.
- `pi_harness/skills/` -- harness-owned skill bodies loaded through `load_skill`.
- `shared/` -- filesystem and runtime logging helpers.
