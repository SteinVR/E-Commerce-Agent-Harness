# W3B: Harness-Owned Skills

## Notes

- Completed task. See `memory_bank/specs/SPEC_W3B.md`.
- Owns skill runtime mechanics: manifest data, lazy loading, loader tool/API, audit events, and removal of `.pi/skills` reads through task-data `read`.
- User clarification: the mechanism should match Codex CLI Harness skill behavior as closely as practical because the primary `gpt-5.4-mini` solver is tuned for that environment.
- User clarification: split the inherited monolithic `verification` skill into two independent workflow skills, `self-review-gate` and `outcome-decision-checklist`, because they are used at different points in the agent workflow.
- Prompt wording for exposing skills belongs to W3A; this task provides the runtime contract W3A can describe.

## Implementation Notes

- Codex CLI compatibility target implemented as progressive disclosure:
  - compact `<available_skills>` manifest in the harness system prompt;
  - full skill body loaded only when the agent calls `load_skill(name)`;
  - skill bodies retain `SKILL.md` structure and frontmatter-derived metadata.
- Deliberate PI deviation from Codex CLI: full skill bodies are not loaded by task `read` from a file path. This is required by the task/harness plane separation: task `read` must only access task workspace data, while `load_skill` is the harness-plane equivalent of Codex skill activation.
- Legacy `verification` skill is removed from the runtime template. The default skill set is now only `outcome-decision-checklist` and `self-review-gate`.
- Audit proof is split:
  - `skill_manifest` proves available harness skills;
  - `skill_load` and `load_skill` tool results prove activation;
  - audit validator rejects legacy `verification` exposure, missing split skills, missing outcome checklist load before accepted outcome decisions, and missing self-review load before successful answer.

## Verification Log

- `npm run typecheck` -- pass.
- `npm run test:smoke` -- pass.
- Review loop:
  - First independent `apm-reviewer` run found P1/P2 issues around runtime skill-audit enforcement, path guard gaps, residual runtime template skill subtree, and incomplete smoke coverage; fixed.
  - Second run found P1/P2 issues around prompt hygiene scope and over-broad `/workspaces/` path blocking; fixed.
  - Third run found P2 doc drift in Pi docs; fixed.
  - Final run approved with no P0/P1/P2 findings.

## Outcome

Implemented harness-owned split skills with lazy `load_skill` activation and removed task-data skill reads.

## Self-Review

- Re-read changed W3B implementation surfaces and checked against `SPEC_W3B` goal, pipeline, ready interfaces, verification, and DoD.
- Confirmed the legacy `verification` skill file is deleted from the runtime template and no longer used as a default path.
- Confirmed `read` no longer has local skill passthrough; skill bodies load only through `load_skill`.
- Confirmed task prompt false-positive and path guard edge cases are covered in smoke tests.
- Issues found during review loop were fixed before handoff.
