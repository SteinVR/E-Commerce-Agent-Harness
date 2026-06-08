# W2B: Watchdog And Retry/Re-Dispatch

## Notes

- Added trial timeout and stall timeout watchdog around Pi prompt execution.
- Added failure classification for auth, quota, stall, runtime, task, and unknown failures.
- Playground retries re-dispatch with a fresh playground trial when the failure is redispatchable and no answer was submitted.
- Session retries use another available profile for redispatchable failures while respecting the fixed run trial contract.
- Missing native `answer` with audit failure is treated as retryable when no answer was submitted.
- Assistant provider errors surfaced in `message_end` are converted into trial errors so auth/quota failures exhaust or rotate profiles.
- `2026-05-19` policy update, superseded on `2026-05-27`: with `pi-3` retired, redispatch could still retry eligible failures but had no second default profile to fail over to.
- `2026-05-27` policy update: default failover order is now primary `pi-3`, then standby `pi-2`, then standby `pi-1`.
- Review fix: accepted answers are now detected only from successful `answer` tool results/execution-end events, not from answer tool start/call.
- Review fix: official session submission is blocked when outcomes are missing, redispatchable errors remain, answers are missing, or audit validation fails.

## Verification Log

- `npm run typecheck` passed.
- `npm run test:smoke` passed.
- `npm run session -- --run-name dev-blocker-check --parallel 2` fails fast on missing `BITGN_API_KEY` instead of starting a broken run.
- Live retry proof: `suite-missing-answer-retry` first hit `missing_answer` on `pi-2`, retried with `pi-3`, then returned `score_summary: 1.000/1 answered=1/1 audit_ok=1/1 errors=0`.
- Live provider-error proof: `suite-provider-error-surfaced` classified `pi-2` usage limit as `quota` and `pi-3` invalidated OAuth token as `auth`.

## Outcome

Done. Retry and watchdog mechanisms are implemented; full dev-run behavior remains gated by `BITGN_API_KEY`.

## Self-Review

Checked that auth/quota/stall classes, provider message errors, failed answer attempts, incomplete sessions, and missing-answer audit failures do not get treated as ordinary completed task attempts.
