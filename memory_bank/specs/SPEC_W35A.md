# SPEC W35A: Codex-Like Todo Planning Tool

## Goal

Upgrade the existing PI `todo` tool from a loose in-memory note list into the closest practical PI equivalent of Codex CLI's `update_plan`: a soft, agent-owned working plan with full-plan updates, clear statuses, one active step, concise progress visibility, and audit snapshots.

This is a planning aid, not a procedural gate. It must help the solver organize work without becoming task evidence, a task-data surface, or a substitute for `outcome`, `load_skill`, `answer`, and audit validation.

## Scope

- `todo` tool API and state model, with Codex `update_plan` semantics as the canonical behavior.
- Codex `update_plan` compatibility review.
- Prompt wording for soft planning semantics.
- Audit events and snapshots for plan state.
- Smoke tests for plan creation, repeated full-plan updates, and status invariants.
- Documentation for the distinction between soft todo and hard checklist.

Out of scope:
- Mandatory procedural enforcement. W35B owns hard checklist behavior.
- Mutation permission. W3C `OutcomeGate` remains the mutation authority.
- Task-data refs. Todo state must never appear in `answer.refs`.

## Sources And Reuse

Do not implement this from scratch.

Use the existing project PI custom-tool pattern as the implementation source:

- current todo implementation: `src/pi_extensions/todo/tools.ts`;
- PI custom tool contract: `docs/pi_agents/04_extensions_custom_tools.md`;
- session registration through `customTools`: `src/pi_harness/session_runner.ts`;
- schema style: `defineTool()` plus TypeBox parameters from `@earendil-works/pi-coding-agent` / `typebox`;
- audit style: existing `tool_call`, `tool_result`, and new `todo_snapshot` events through `AuditLogger`.

Implementation rule: build this as a project PI custom tool registered by `session_runner.ts` through `customTools`, starting from the existing `src/pi_extensions/todo/tools.ts`. Match Codex CLI `update_plan` at the tool API and behavior level, but implement it with PI `defineTool()` and TypeBox. Do not add a separate extension/plugin loading path.

## Pipeline

1. Review Codex `update_plan` behavior used in this project: full ordered plan submission, `step` text, statuses, optional explanation, one `in_progress`, incremental progress through repeated full-plan updates, and concise progress reporting.
2. Define the PI `todo` state model around ordered plan items:
   - `pending`;
   - `in_progress`;
   - `completed`.
3. Make the canonical `todo` call accept a full ordered plan, matching Codex `update_plan` shape as closely as PI tool schemas allow.
4. Remove the old `action`/`id` API instead of preserving compatibility branches.
5. Enforce plan-shape invariants in the tool:
   - at most one `in_progress`;
   - no empty `step` text;
   - status vocabulary exactly `pending`, `in_progress`, `completed` in canonical input/output;
   - a successful update replaces the visible plan with the supplied full plan;
   - no status aliases in the canonical API.
6. Emit audit-visible todo snapshots after every successful state change.
7. Keep the tool scoped to one trial session and in-memory only.
8. Update prompt text to describe `todo` as a soft working plan, not a required checklist.
9. Add smoke tests for normal and invalid plan transitions.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Todo tool state/API | `src/pi_extensions/todo/tools.ts` | W35A |
| Session wiring | `src/pi_harness/session_runner.ts` | W35A |
| Prompt wording | `src/pi_harness/prompt_builder.ts` | W35A |
| Audit validation helpers, if needed | `src/pi_harness/audit_validator.ts` | W35A |
| Extension docs | `src/pi_extensions/todo/README.md`, `src/pi_extensions/README.md` | W35A |

## Ready Interfaces

Canonical Codex-like surface:

```text
todo(
  explanation="Optional brief reason for the plan update.",
  plan=[
    { step: "Inspect workspace", status: "completed" },
    { step: "Decide outcome", status: "in_progress" },
    { step: "Verify and answer", status: "pending" }
  ]
)
```

This should mirror Codex `update_plan` behavior:

```text
parameters:
  explanation?: string
  plan: Array<{ step: string; status: "pending" | "in_progress" | "completed" }>
```

Every successful call must emit an audit event with the full normalized plan:

```text
todo_snapshot {
  count,
  explanation?,
  plan: [{ step, status }]
}
```

`todo` results should be compact and human-readable, similar to Codex plan output:

```text
[completed] Inspect workspace
[in_progress] Decide outcome
[pending] Verify and answer
```

## Invariants

- `todo` is harness state, not task data.
- `todo` item status cannot satisfy procedural checklist requirements. A normalized `todo_snapshot` may be used only as mechanical evidence for an explicit "soft plan exists" checklist item.
- `todo` cannot permit task mutation.
- `todo` cannot be included in `answer.refs`.
- A plan may be empty only before the first successful plan update, or when the submitted full plan is intentionally empty.
- A non-empty plan may have zero or one `in_progress`, never more than one.
- Invalid status or empty `step` text must fail before changing state.
- The tool must not accept `action`, `id`, `items`, `updates`, `done`, or `complete` as alternate planning APIs.

## Verification

- `npm run typecheck`
- `npm run test:smoke`
- Targeted smoke for Codex-like full-plan submission with `step` and `status`.
- Targeted smoke for repeated full-plan updates moving progress from one item to the next.
- Targeted smoke proving multiple `in_progress` items are rejected atomically.
- Targeted smoke proving empty `step` text fails without mutating current plan.
- Targeted smoke proving legacy `action`/`id`/status-alias calls are rejected.
- Audit fixture proving `todo_snapshot` records normalized plan state.

## Definition Of Done

- The PI `todo` tool is close enough to Codex `update_plan` that a solver model can use the same mental pattern.
- The tool has strict plan-shape validation but no hard workflow authority.
- Audit shows normalized todo state after successful changes.
- Prompt/docs clearly separate soft `todo` from hard `checklist`.
- Existing task-data and mutation tools continue to work unchanged.
