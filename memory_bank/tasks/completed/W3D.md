# W3D: Session Parallelism

## Notes

- Completed task. See `memory_bank/specs/SPEC_W3D.md`.
- Implemented the new scheduler model in `src/pi_harness/session_scheduler.ts`:
  - default session concurrency is `5`;
  - `--parallel <n>` overrides session concurrency;
  - normal jobs run on the first configured primary profile;
  - standby profiles initially activated only for `auth`/`quota` failure classes;
  - non-profile retries, such as `missing_answer`, retry on the active profile without failover;
  - structured scheduler events cover queue, assignment, retry, profile failover, completion, and failure.
- Post-W3D correction on 2026-05-23: architecture now requires standby failover for recoverable profile/infrastructure failures beyond auth/quota, including runtime/server and stall failures, and trial lifecycle safety blocks `endTrial`/submission for unsafe attempts while preserving Pi session state.
- Rewired `playground-suite` and `session` from profile-group distribution to session-count scheduler jobs.
- Reports now include scheduler events plus per-outcome attempt/retry/profile attribution.
- Self-review fix: scheduler supports an `onJobFinal` hook so official `session` jobs call `endTrial` and record score immediately after each terminal job, instead of waiting for the whole queue to finish.

## Verification Log

- `npm run typecheck` -- passed.
- `npm run test:smoke` -- passed.
- Targeted scheduler smoke coverage:
  - default concurrency is exactly `5`;
  - `--parallel 2` caps active jobs at `2`;
  - quota failure emits `scheduler_profile_failover` and retries on standby profile;
  - task retry emits `scheduler_job_retry` but does not activate standby profile;
  - scheduler attribution preserves attempt, profile, retry reason, audit path, trial id, and task id.
- Live tandem playground check:
  - command: `npm run playground-suite -- --run-name w3e-live-tandem --parallel 2 t01 t02`;
  - report: `logs/sessions/playground_w3e-live-tandem_1779543904436.json`;
  - result: `2.000/2`, `answered=2/2`, `audit_ok=2/2`, `errors=0`.

## Outcome

Done.

- Added `src/pi_harness/session_scheduler.ts`.
- Added `isProfileFailoverFailure` to `src/pi_harness/profile_rotation.ts`.
- Updated `src/pi_harness/cli.ts` so `playground-suite` and `session` use session-count jobs instead of profile groups.
- Added immediate per-job session scoring/finalization through the scheduler finalizer hook.
- Updated `src/pi_harness/README.md` and `src/README.md` for scheduler behavior.

## Self-Review

Completed.

- Re-read `SPEC_W3D`, changed scheduler/CLI/report code, smoke coverage, and README updates.
- Checked that profile count no longer caps normal parallelism.
- Checked that standby profile activation is limited to `auth`/`quota`.
- Checked report attribution for trial, attempt, profile, retry reason, score, and audit path.
- Found and fixed delayed official-session trial finalization by adding `onJobFinal`.
- No unresolved W3D issues found.
