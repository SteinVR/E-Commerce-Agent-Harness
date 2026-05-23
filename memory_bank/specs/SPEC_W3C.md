# SPEC W3C: Procedural Gates

## Goal

Enforce procedural correctness in runtime hooks and gates, starting with outcome-before-mutation, instead of relying only on prompt text.

## Scope

- Outcome decision state.
- Mutation permission checks around `write`, `delete`, `mkdir`, and `move`.
- Final answer validation.
- Audit events for gate decisions and blocked operations.
- Tests for allowed and blocked paths.

Out of scope: skill loading mechanics except where outcome decision consumes a skill through the W3B mechanism.

## Pipeline

1. Define the outcome decision state machine.
2. Add pre-mutation hook checks for all task workspace mutation tools.
3. Block mutation until outcome decision permits implementation.
4. Validate final `answer` against outcome state and audit findings.
5. Emit audit events for outcome decisions, blocked mutations, allowed mutations, and final validation.
6. Add smoke tests for mutation-before-outcome, denied outcome, allowed mutation, and answer-only paths.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Outcome decision state | `src/pi_harness/outcome_gate.ts` | W3C |
| Mutation hook | `src/pi_extensions/bitgn_trial_tools/tools.ts` | W3C |
| Gate audit findings | `src/pi_harness/audit_validator.ts` | W3C |

## Ready Interfaces

Minimum state model:

```text
UNKNOWN -> OUTCOME_OK permits mutation
UNKNOWN -> OUTCOME_DENIED_* blocks mutation and permits answer
UNKNOWN -> NEED_CLARIFICATION blocks mutation and permits answer
```

All task mutations must pass through the gate before invoking the task workspace operation.

## Verification

- `npm run typecheck`
- `npm run test:smoke`
- Targeted smoke where early mutation is blocked.
- Targeted smoke where `OUTCOME_OK` permits mutation.
- Targeted smoke where clarification/denied outcome finishes through `answer` without mutation.

## Definition Of Done

- Runtime blocks mutation-before-outcome.
- Gate behavior is visible in audit.
- Final answer validation checks outcome consistency.
- Prompt text is no longer the only enforcement layer for procedural rules.
