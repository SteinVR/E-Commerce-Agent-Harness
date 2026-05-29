# W2C: Reports And Audit Dashboards

## Notes

- Added JSONL audit logs under `logs/runtime/`.
- Added per-session and playground-suite JSON/TSV reports under `logs/sessions/`.
- Added audit artifacts for prompt, system prompt, workspace snapshot, workspace-after snapshot, tool calls, answer, errors, and trial result.
- Added `audit_validator.ts` for compact validation findings.
- Audit validation now checks that loaded AGENTS/skill context stays inside the per-trial workspace.
- Assistant `message_end` audit entries include text snippets, stop reason, error message, and summarized provider diagnostics.
- Added `profile-health` to summarize recent audit/session evidence by profile without launching another trial.
- Added opt-in `--require-healthy-profiles` preflight for `session` and `playground-suite`, plus `profile-health --fail-on-unhealthy`.
- Review fix: runtime skill loading is filtered to the per-trial workspace, so profile/global skills are not included in the agent prompt.

## Verification Log

- Live t01 audit recorded prompt, native tools, answer, and validation.
- `validateAuditLog` was used on the t01 audit after tightening checks and found the local-path misuse pattern, which was then corrected in tool guards and instructions.
- Live t02 post-isolation audit recorded only workspace AGENTS and workspace verification skill in `session_resources`.
- Live `playground-suite` smoke wrote `logs/sessions/playground_suite-smoke_1779122534422.json` and `.tsv` with score summary `2.000/2`, both audits clean.
- Live missing-answer retry proof wrote `logs/sessions/playground_suite-missing-answer-retry_1779122936368.json` with normalized `scoreAvailable: true`.
- Redaction was narrowed to credential-looking substrings so non-secret provider diagnostics such as usage limits and invalidated OAuth status remain debuggable.
- Older `npm run profile-health -- --since-minutes 240` evidence reported live profile blockers from then-recent artifacts.
- Older `npm run playground-suite -- --run-name preflight-block-check --parallel 2 --require-healthy-profiles --health-since-minutes 240 t02` failed before starting a trial with `pi-2=quota, pi-3=auth`.
- Older `npm run profile-health -- --since-minutes 240 --fail-on-unhealthy` printed health rows and exited nonzero for the same blockers.
- `2026-05-19` policy update, superseded on `2026-05-27`: `pi-3` was retired, so active profile-health/preflight rows were based on configured profile `pi-2` only.
- `2026-05-27` policy update: active profile-health/preflight rows now use configured default order `pi-3`, `pi-2`, `pi-1`.

## Outcome

Done. Parallel runs are observable and reproducible through audit logs and compact reports.

## Self-Review

Checked that logs redact credential-looking values, preserve enough context for debugging agent behavior/provider failures, flag local context leakage, verify successful answer results, and carry score/state into compact reports.
