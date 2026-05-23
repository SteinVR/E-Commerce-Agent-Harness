# SPEC W3E: Integration Smokes

## Goal

Verify that W3A-W3D work together as one Native Environment harness before returning to the dev score loop.

## Scope

- End-to-end prompt artifact inspection.
- End-to-end skill loading proof.
- End-to-end procedural gate proof.
- End-to-end scheduler proof.
- Compact smoke report for Wave 3 acceptance.

Feature-specific unit tests remain owned by W3A-W3D. W3E owns cross-feature integration.

## Pipeline

1. Run the mandatory Wave 3 acceptance matrix below.
2. Inspect audit logs for prompt hygiene, skill loading, gate events, scheduler events, and profile/session attribution.
3. Record results in the Wave 3 task journal and project state.
4. Fix integration gaps or send findings back to W3A-W3D before closing Wave 3.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Wave 3 integration evidence | `logs/runtime/`, `logs/sessions/`, `memory_bank/tasks/W3E.md` | W3E |

## Ready Interfaces

Mandatory acceptance matrix:

| ID | Case | Required evidence |
|----|------|-------------------|
| NE-PROMPT | Generated prompt artifact uses task workspace wording and contains no forbidden Native Environment terms. | `system_prompt_*.json` or fixture plus audit validation pass |
| NE-SKILL | Verification skill loads through harness skill loader, not task `read`. | Audit events for skill manifest and `load_skill`; no `.pi/skills` task read |
| NE-GATE-BLOCK | Mutation before outcome decision is blocked. | Gate audit event plus failed mutation result |
| NE-GATE-ALLOW | `OUTCOME_OK` permits a focused mutation and final `answer`. | Gate audit event, mutation audit event, successful answer |
| NE-GATE-NO-MUTATION | Clarification or denied outcome finishes through `answer` without mutation. | Outcome audit event, answer audit event, zero mutation events |
| NE-SCHED-DEFAULT | Scheduler default concurrency is exactly `5`. | Scheduler test/smoke log with `scheduler_queue_created` concurrency `5` |
| NE-SCHED-FLAG | `--parallel <n>` overrides concurrency. | Scheduler test/smoke log with requested concurrency |
| NE-SCHED-FAILOVER | Standby profile activates only after quota/auth failure. | `scheduler_profile_failover` event with failure classification and replacement profile |
| NE-SCHED-ATTRIBUTION | Reports preserve trial, attempt, profile, retry, score, and audit path. | `logs/sessions/*.json` report fixture or smoke output |

## Verification

- `npm run typecheck`
- `npm run test:smoke`
- Mandatory acceptance matrix evidence for all `NE-*` cases.
- Manual audit artifact inspection summarized in `memory_bank/tasks/W3E.md`.

## Definition Of Done

- Native Environment prompt hygiene is proven in generated artifacts.
- Harness skill loading is proven without task-data skill reads.
- Procedural gates are proven in audit.
- Scheduler default concurrency, flag override, failover, and attribution semantics are proven by required matrix evidence.
- Wave 4 dev score loop is unblocked except for `BITGN_API_KEY`.
