# SPEC W35B: Harness Checklist Extension

## Goal

Add a separate harness-owned `checklist` extension for required ordered procedural checkpoints that the solver must complete before final answer submission.

Unlike `todo`, checklist is not agent-owned planning. It is a harness-owned runbook/checkpoint mechanism. The agent can advance it only when the required evidence exists or is explicitly supplied according to the checkpoint contract.

## Scope

- New PI extension under `src/pi_extensions/checklist/`.
- Checklist state model and API.
- Default checklist for the existing trial workflow.
- Integration with existing audit events and W3C outcome/final-answer gates.
- Prompt wording that distinguishes checklist from todo.
- Audit validation for incomplete or out-of-order required checkpoints.
- Smoke tests for ordered progression, evidence checks, answer blocking, and non-OK paths.

Out of scope:
- Replacing `OutcomeGate`. Checklist must consume or validate outcome gate evidence, not duplicate mutation permission.
- A general workflow language, DSL, or external policy engine.
- Task-specific dynamic checklist generation from arbitrary workspace docs.
- Using checklist state as `answer.refs`.

## Sources And Reuse

Do not build a new plugin/runtime layer.

Use the existing project PI custom-tool pattern as the implementation source:

- W35A `todo` implementation after its Codex-like rewrite, for the small in-memory tool shape;
- PI custom tool contract: `docs/pi_agents/04_extensions_custom_tools.md`;
- session registration through `customTools`: `src/pi_harness/session_runner.ts`;
- schema style: `defineTool()` plus TypeBox parameters from `@earendil-works/pi-coding-agent` / `typebox`;
- audit style: existing `tool_call`, `tool_result`, `outcome_decision`, `mutation_gate`, `skill_load`, and `final_answer_validation` events;
- existing procedural gate: `src/pi_harness/outcome_gate.ts`;
- existing audit validator patterns: `src/pi_harness/audit_validator.ts`.

Implementation rule: build `checklist` as a project PI custom tool under `src/pi_extensions/checklist/`, registered by `session_runner.ts` through `customTools`. Use the W35A `todo` tool shape as the closest local starting point. Reuse existing evidence and gates; do not add a separate extension/plugin loading path, workflow engine, policy DSL, or second mutation-permission system.

## Pipeline

1. Define a minimal checklist model based on existing runtime workflow steps, not a new workflow framework.
2. Create `src/pi_extensions/checklist/tools.ts` with an in-memory per-trial checklist state.
3. Seed the default checklist from harness code at session start.
4. Expose simple operations:
   - view current checklist;
   - advance or complete the current checkpoint;
   - report blockers for incomplete checkpoints.
5. Require ordered progression: the next required checkpoint cannot be completed before earlier required checkpoints.
6. Attach checkpoints to existing audit evidence wherever possible:
   - `context` call;
   - `tree` call;
   - task AGENTS/environment docs read;
   - `todo_snapshot`;
   - `load_skill` for `outcome-decision-checklist`;
   - `outcome_decision`;
   - mutation gates for mutation tasks;
   - `load_skill` for `self-review-gate`;
   - `final_answer_validation`;
   - `answer`.
7. Integrate final answer validation so `answer` checks required pre-answer checkpoints before submission, and audit validation fails when required checkpoints are incomplete.
8. Add audit events for checklist creation, completion attempts, accepted completions, rejected completions, and final checklist validation.
9. Update prompt text to instruct the solver to use `todo` for its own plan and `checklist` for mandatory harness checkpoints.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Checklist tool state/API | `src/pi_extensions/checklist/tools.ts` | W35B |
| Checklist model/gate helper | `src/pi_harness/checklist_gate.ts` | W35B |
| Session wiring | `src/pi_harness/session_runner.ts` | W35B |
| Prompt wording | `src/pi_harness/prompt_builder.ts` | W35B |
| Answer/final validation integration | `src/pi_extensions/bitgn_trial_tools/tools.ts`, `src/pi_harness/outcome_gate.ts` if needed | W35B |
| Audit validation | `src/pi_harness/audit_validator.ts` | W35B |
| Extension docs | `src/pi_extensions/checklist/README.md`, `src/pi_extensions/README.md` | W35B |

## Ready Interfaces

Minimum checklist item:

```text
{
  id: "startup-context",
  text: "Call context to load canonical runtime context",
  required: true,
  status: "pending" | "completed" | "blocked",
  evidence: "tool_call:context"
}
```

Minimum tool surface:

```text
checklist(action="list")
checklist(action="complete", id="startup-context", note="context loaded")
checklist(action="status")
```

Completion semantics:

```text
complete(id) -> accepted only when:
  - id is the current required pending checkpoint, or all earlier required checkpoints are completed;
  - checkpoint evidence rule is satisfied by audit state, or the checkpoint explicitly allows manual note evidence;
  - accepting the checkpoint does not contradict outcome/final-answer state.
```

Default required checklist:

```text
1. startup-context: context was called.
2. startup-tree: tree root="/" level=2 was called.
3. workspace-rules: task AGENTS/manifest and linked required docs were read or absence was handled.
4. soft-plan: todo contains a non-empty current plan.
5. outcome-checklist-skill: outcome-decision-checklist was loaded before outcome decision.
6. outcome-decision: outcome was recorded, or final answer records a non-mutation outcome.
7. implementation-gates: if mutation occurred, each successful mutation has same-attempt mutation_gate evidence.
8. self-review-skill: self-review-gate was loaded before answer.
9. pre-answer-checklist: all required pre-answer checklist items were complete when answer began.
```

The exact item names may change during implementation, but the behavioral coverage must remain.

## Evidence Model

Use existing audit log events as the evidence source. Do not ask the model to self-certify a checkpoint when the harness can verify it.

Allowed evidence types:

- direct audit event exists;
- direct audit event with expected tool/name/status;
- no successful mutation occurred;
- successful mutation events all have matching gate evidence;
- explicit manual note only for checkpoints that cannot be mechanically verified.

Rejected evidence patterns:

- todo item marked `completed`, except that a normalized `todo_snapshot` may satisfy the explicit `soft-plan` checkpoint;
- assistant text claim;
- `answer.message`;
- task workspace file content unless a checkpoint explicitly names that file read as evidence.

## Invariants

- `checklist` is harness state, not task data.
- `checklist` is distinct from `todo`.
- Required checklist steps are ordered.
- A later required checkpoint cannot hide an earlier incomplete checkpoint.
- Final answer cannot be accepted as clean when required pre-answer checklist items are incomplete at answer time.
- Mutation permission remains owned by `OutcomeGate`.
- Checklist audit findings must not mark a run failed merely because a non-applicable mutation checkpoint had no mutation evidence.

## Verification

- `npm run typecheck`
- `npm run test:smoke`
- Targeted smoke proving out-of-order completion is rejected.
- Targeted smoke proving mechanical evidence can complete the matching checkpoint.
- Targeted smoke proving missing `self-review-gate` load blocks or invalidates final answer.
- Targeted smoke proving answer-time checklist validation runs before final answer acceptance.
- Targeted smoke proving answer-only non-OK outcomes do not require mutation evidence.
- Targeted smoke proving successful mutations still require W3C same-attempt mutation gate evidence.
- Audit fixture proving incomplete required checkpoints produce validation findings.

## Definition Of Done

- `checklist` exists as a separate harness-owned extension.
- The default trial workflow has an ordered required checklist.
- Completion is evidence-backed wherever audit can prove the step.
- `answer`/audit validation catches incomplete required checkpoints.
- The implementation reuses existing W3B/W3C skill and outcome evidence instead of inventing a parallel permission system.
- Documentation and prompt wording make the todo/checklist split unambiguous.
