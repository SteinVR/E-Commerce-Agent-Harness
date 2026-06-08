# pi_extensions/

## Script Graph
```text
bitgn_trial_tools/tools.ts -> pi_harness/bitgn_proxy_client.ts
harness_skills/tools.ts -> pi_harness/skill_registry.ts
todo/tools.ts
checklist/tools.ts -> pi_harness/checklist_gate.ts
codeact/tools.ts -> pi_harness/codeact_gate.ts
```

## Scripts
- `bitgn_trial_tools/` -- native BitGN trial tools exposed to Pi sessions.
- `harness_skills/` -- harness-plane skill loader tool exposed to Pi sessions.
- `todo/` -- in-memory soft planning tool for the solving agent with Codex-like full-plan updates.
- `checklist/` -- strict-mode ordered checkpoint tool.
- `codeact/` -- CodeAct-preview proposal and commit tools.
