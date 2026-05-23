# W3C: Procedural Gates

## Notes

- Implemented procedural gate state in `src/pi_harness/outcome_gate.ts`.
- Added `outcome` task tool to record outcome decisions before mutations.
- `write`, `delete`, `mkdir`, and `move` now pass through the outcome gate before proxy mutation.
- `answer` now runs final outcome consistency validation and emits audit evidence.
- Audit validation now detects mutation-before-outcome, mutation-after-non-OK outcome, missing/mismatched answer outcome, and missing final validation.
- Review fix: W3C audit validation no longer requires W3B skill manifest/load checks by default; skill audit is opt-in.
- Review fix: successful mutation now requires same-attempt `mutation_gate` evidence in audit validation.

## Verification Log

- `npm run typecheck` -- passed.
- `npm run test:smoke` -- passed.
- Targeted smoke coverage added for blocked early mutation, `OUTCOME_OK`-allowed mutation, denied answer-only path, and final answer mismatch state.
- Post-review rerun: `npm run typecheck && npm run test:smoke` -- passed.
- Review findings addressed: missing `mutation_gate` invariant, W3C/W3B audit coupling, and direct smoke coverage for all mutation tools.
- Additional stale-gate guard added and verified: a previous mutation gate cannot satisfy a later mutation result.
- Final independent `apm-reviewer` pass: no P0/P1/P2/P3 findings; gate decision `APPROVE`.

## Outcome

Complete. Runtime mutation permission is now enforced by code, visible in audit, and covered by smoke tests.

## Self-Review

- Re-read changed implementation and smoke artifacts against `memory_bank/specs/SPEC_W3C.md`.
- Checked the state machine for unknown, OK, denied, clarification, unsupported, and internal-error states.
- Checked mutation hooks run before proxy calls and blocked mutation does not reach the proxy.
- Checked final answer validation rejects mismatched recorded outcomes.
- Checked review fixes against `memory_bank/specs/SPEC_W3C.md`; no W3B skill checks are required for the core W3C audit path.
- Independent reviewer re-checked the previous P2 issues and approved the W3C gate scope.
- No issues found after the final `typecheck` and `test:smoke` runs.
