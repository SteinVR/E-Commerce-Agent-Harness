# W3E: Integration Smokes

## Notes

- Completed task. See `memory_bank/specs/SPEC_W3E.md`.
- Owns end-to-end verification after W3A-W3D, not feature-specific unit tests that belong inside those tasks.
- Compact smoke report written by the TypeScript smoke suite:
  - `logs/project/reports/w3e_integration_smoke.json`
- Post-W3D correction smoke coverage now also includes runtime/server failover and closure-safe trial lifecycle guards.
- Live tandem playground report:
  - `logs/sessions/playground_w3e-live-tandem_1779543904436.json`

### Acceptance Matrix

| ID | Status | Evidence |
|----|--------|----------|
| NE-PROMPT | Pass | Prompt builder fixture and live `system_prompt_*.json` artifacts passed prompt hygiene through audit validation. |
| NE-SKILL | Pass | Smoke audit proves `skill_manifest` and `load_skill`; live audits show both split skills loaded by harness loader. |
| NE-GATE-BLOCK | Pass | Smoke audit `smoke_gate_hook` shows mutation before outcome blocked by `mutation_gate allowed=false` and failed mutation result. |
| NE-GATE-ALLOW | Pass | Smoke `smoke_verified_mutation` and live `t01`/`t02` audits show `OUTCOME_OK`, allowed mutation gates, successful mutation, final answer. |
| NE-GATE-NO-MUTATION | Pass | Smoke `smoke_denied_answer` shows denied outcome and final answer with no mutation events. |
| NE-SCHED-DEFAULT | Pass | Smoke scheduler event `scheduler_queue_created` has concurrency `5`. |
| NE-SCHED-FLAG | Pass | Smoke scheduler event for `--parallel 2` has concurrency `2`; live report also shows concurrency `2`. |
| NE-SCHED-FAILOVER | Pass | Smoke scheduler emits `scheduler_profile_failover` after quota classification and retries on standby profile. |
| NE-SCHED-RUNTIME-FAILOVER | Pass | Smoke scheduler emits `scheduler_profile_failover` after runtime/server classification and retries on standby profile. |
| NE-SCHED-ATTRIBUTION | Pass | Smoke and live reports preserve trial, attempt, profile, retry, score, and audit path. |

## Verification Log

- `npm run typecheck` -- passed.
- `npm run test:smoke` -- passed.
- Live tandem playground:
  - command: `npm run playground-suite -- --run-name w3e-live-tandem --parallel 2 t01 t02`;
  - report: `logs/sessions/playground_w3e-live-tandem_1779543904436.json`;
  - result: `2.000/2`, `answered=2/2`, `audit_ok=2/2`, `errors=0`.
- Manual audit inspection:
  - live report contains `scheduler_queue_created`, two concurrent `scheduler_job_assigned`, and `scheduler_job_completed` events;
  - live audits contain `skill_manifest`, `skill_load`, `outcome_decision`, `mutation_gate`, `final_answer_validation`, `audit_validation ok`, and `trial_result score=1`;
  - no provider, prompt hygiene, or context leak findings appeared in live audit validation.

## Outcome

Done.

Wave 3 integration is accepted. Wave 4 dev score loop can proceed with `BITGN_API_KEY` loaded from local `.env`.

## Self-Review

Completed.

- Re-read `SPEC_W3E` and checked every mandatory `NE-*` case against smoke or live evidence.
- Checked the live tandem report for scheduler event structure, concurrency, profile/session attribution, score, and audit paths.
- Checked live audit event excerpts for prompt, skill, gate, final validation, audit validation, and trial result evidence.
- No unresolved W3E issues found.
