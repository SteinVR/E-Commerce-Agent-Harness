# pi_extensions/

## Script Graph
```text
bitgn_trial_tools/tools.ts -> pi_harness/bitgn_proxy_client.ts
harness_skills/tools.ts -> pi_harness/skill_registry.ts
checklist/tools.ts -> pi_harness/checklist_gate.ts
todo/tools.ts
```

## Scripts
- `bitgn_trial_tools/` -- native BitGN trial tools exposed to Pi sessions.
- `harness_skills/` -- harness-plane skill loader tool exposed to Pi sessions.
- `checklist/` -- harness-owned ordered checkpoint tool for mandatory procedural evidence.
- `todo/` -- in-memory soft planning tool for the solving agent with Codex-like full-plan updates.
