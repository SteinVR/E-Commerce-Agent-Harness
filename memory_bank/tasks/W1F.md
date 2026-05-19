# W1F: Harness Session Runner And CLI

## Notes

- Added `src/pi_harness/cli.ts` with `benchmark`, `playground`, `session`, `submit`, and `probe-session`.
- Added `src/pi_harness/session_runner.ts` for workspace creation, Pi session startup, model/profile binding, native tool registration, prompt execution, watchdog, and audit validation.
- Added npm scripts for all CLI entrypoints.

## Verification Log

- `npm run benchmark` returned live benchmark metadata.
- `npm run playground -- --task-id t01 --profile pi-2` completed a live playground trial.
- `npm run session -- --run-name dev-blocker-check --parallel 2` correctly fails fast when `BITGN_API_KEY` is absent.

## Outcome

Done. CLI entrypoints exist and bind profile selection, lifecycle, workspaces, Pi sessions, and logs.

## Self-Review

Checked command parsing, proxy lifecycle, workspace cleanup, trial end handling, and score/report artifact paths.
