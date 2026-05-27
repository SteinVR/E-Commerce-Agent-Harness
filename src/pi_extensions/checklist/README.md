# checklist/

## Script Graph
```text
tools.ts -> ../pi_harness/checklist_gate.ts
```

## Scripts
- `tools.ts` -- harness-owned ordered checkpoint custom tool with evidence-backed completion, status inspection, and audit logging.

## Contract

`checklist` is the hard harness checkpoint list, separate from the soft `todo` plan:

```text
checklist(action="list")
checklist(action="status")
checklist(action="complete", id="startup-context", note="context loaded")
checklist(action="complete", id="self-review-refs", verdict="PASS", note="refs cover every file read or modified")
```

- `list` and `status` return the current ordered checkpoint state.
- `complete` only accepts the current required checkpoint and validates audit evidence before advancing.
- Reasoning checkpoints require `verdict="PASS"` or `verdict="FAIL"` plus a note.
- Outcome-checklist `FAIL` is a resolved non-OK path when it matches the submitted outcome.
- Self-review `FAIL` is retryable but blocks final answer until the same checkpoint is completed with `PASS`.
- `checklist` emits `tool_call` / `tool_result` plus checklist-specific audit events for creation, attempt, acceptance, rejection, and final validation.
- `checklist` never mutates task data and never replaces `outcome` or `answer`.
