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
```

- `list` and `status` return the current ordered checkpoint state.
- `complete` only accepts the current required checkpoint and validates audit evidence before advancing.
- `checklist` emits `tool_call` / `tool_result` plus checklist-specific audit events for creation, attempt, acceptance, rejection, and final validation.
- `checklist` never mutates task data and never replaces `outcome` or `answer`.
