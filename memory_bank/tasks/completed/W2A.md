# W2A: Multi-Profile Rotation And Grouping

## Notes

- Initially added default round-robin profiles `pi-2,pi-3`.
- Added profile groups via `PI_PROFILE_GROUPS`, and session `--parallel` distributes trial IDs round-robin across groups.
- Added the same group-based parallelism to keyless `playground-suite` sweeps.
- Added `ProfileRoundRobin` and failure-aware exhaustion handling.
- `2026-05-19` policy update, superseded on `2026-05-27`: `pi-3` was retired, so the active default profile list became `pi-2` only. Grouping support remained available, but normal runs used one group.
- `2026-05-27` policy update: active default profile order is now `pi-3`, `pi-2`, `pi-1`.

## Verification Log

- Smoke test covers profile parsing and round-robin distribution.
- Earlier `npm run profiles:status` confirmed stored auth for `pi-2` and `pi-3`.
- Live `playground-suite` smoke ran `t01` on `pi-2` and `t02` on `pi-3` in two parallel groups.

## Outcome

Done. The harness supports profile rotation and group-based parallel session/playground-suite execution; active defaults currently run `pi-3` primary with `pi-2` and `pi-1` standby.

## Self-Review

Checked deterministic ordering, empty-profile rejection, and group fallback behavior.
