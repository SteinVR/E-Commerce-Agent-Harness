# W4A: Full Dev Session Baseline

## Notes

- Migrated from the old W3A journal when the dev score loop moved to Wave 4.
- Full `bitgn/pac1-dev` session requires `BITGN_API_KEY`.
- Current environment has no `BITGN_API_KEY`, so session mode cannot start a real run.
- Keyless playground proofs exist from earlier `pi-2`/`pi-3` runs, but they do not satisfy the official 43-task dev run requirement.
- Added `playground-suite` as a keyless fallback sweep path for all 43 dev tasks; active runs used `pi-2` only with `--parallel 1` until the `2026-05-27` profile policy update.
- `2026-05-27` policy update: active runs now use `pi-3` primary, then `pi-2`, then `pi-1` as standby failover profiles.
- Attempted full keyless sweep, then stopped it after audit revealed profile execution blockers that would invalidate the score sample.

## Verification Log

- `npm run session -- --run-name dev-blocker-check --parallel 2` returned `ERROR BITGN_API_KEY is required for session mode`.
- Playground proof exists, but this is not a substitute for the full 43-task dev baseline.
- `t02` through `pi-3` after context isolation returned `score=1.0`, `answered=true`, `audit=ok`.
- `npm run playground-suite -- --run-name suite-smoke --parallel 2 t01 t02` returned `score_summary: 2.000/2 answered=2/2 audit_ok=2/2 errors=0`.
- Suite report: `logs/sessions/playground_suite-smoke_1779122534422.json`.
- Missing-answer retry proof: `PI_PROFILE_GROUPS=pi-2,pi-3 npm run playground-suite -- --run-name suite-missing-answer-retry --parallel 1 t02` retried `pi-2` missing-answer failure with `pi-3` and returned `score_summary: 1.000/1 answered=1/1 audit_ok=1/1 errors=0`.
- Full keyless `dev-keyless-sweep` started but was interrupted after repeated provider-level failures. It produced useful diagnostics, including `t04` wrong outcome selection and repeated no-answer/provider-error failures.
- Older `suite-provider-error-surfaced` proved provider-error surfacing: `pi-2` returned usage-limit/quota errors; `pi-3` returned invalidated OAuth token/auth errors.
- Older `npm run profile-health -- --since-minutes 1440` evidence summarizes those blockers as `pi-2 quota` and `pi-3 auth`; the `pi-2` quota reset was `2026-05-18 23:02:22 CEST`.
- `--require-healthy-profiles` preflight prevents `session`/`playground-suite` from spending trials while recent health is bad; short-window health currently has no fresh audit evidence until the next playground/session run.
- `2026-05-19` direct minimal Pi live checks: `pi-3` failed with `Your authentication token has been invalidated. Please try signing in again.`; `pi-2` returned `OK`.
- `2026-05-19` user confirmed `pi-3` would not be restored. Harness defaults, docs, and run policy used only `pi-2` until this was superseded on `2026-05-27`.
- `2026-05-27` user changed active harness profile order to `pi-3`, `pi-2`, `pi-1`.

## Outcome

Blocked for official completion. W4A-W4D remain incomplete until a BitGN API key is available and a full dev session can be run; `playground-suite` can be used for keyless diagnostics.

## Self-Review

Checked that the missing API key is not silently bypassed, that no score claim is recorded without evidence, that playground-only evidence remains labeled as non-substitute proof, and that current active profile order is documented separately from older playground evidence.
