# W1H: Playground Smoke

## Notes

- Ran one live `bitgn/pac1-dev` playground task through native Pi tools.
- Trial: `vm2-Lx924L4tGPCJPvYgMz5eZhLUnDE`, task `t01`, profile `pi-2`.
- Ran a second live playground proof after context isolation.
- Trial: `vm2-Lx94GUEyiGvLpBwKc4W9KPqSuxL`, task `t02`, profile `pi-3`.

## Verification Log

- CLI output: `answered=true audit=ok`.
- Follow-up `get_trial` returned `score=1.0`, `state=3`.
- Audit file: `logs/runtime/2026-05-18T16-17-51-188Z_playground_t01_pi-2_12664813/audit.jsonl`.
- Post-isolation CLI output: `task=t02 ... profile=pi-3 score=1.000 answered=true audit=ok`.
- Post-isolation audit file: `logs/runtime/2026-05-18T16-34-40-960Z_playground_attempt1_t02_pi-3_1131b1a3/audit.jsonl`.

## Outcome

Done. A Pi agent completed a real playground task without an agent-visible `bitgn` CLI command.

## Self-Review

Checked score, answer call, refs, tool call sequence, audit findings, and loaded context files.
