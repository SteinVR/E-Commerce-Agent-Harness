---
name: strict-checklist
description: "Strict-mode ordered checkpoint guidance. Use with the checklist tool to complete required startup, policy, mutation, and pre-answer checkpoints."
use-conditions: "Load in strict mode before advancing checklist checkpoints and before final answer."
version: "1"
source: "bitgn-pi-harness"
---

# Strict Checklist

Strict mode uses a harness-owned `checklist` tool in addition to the normal `todo`, `outcome`, `mutation_plan`, and `answer` gates.

`todo` remains your soft working plan. `checklist` is a required ordered runbook. It is not task evidence and must never appear in `answer.refs`.

## Required Flow

Complete checklist items in order:

1. `strict-checklist-skill` -- this `strict-checklist` skill was loaded before advancing strict checkpoints.
2. `startup-context` -- canonical task context was requested or a context failure was recorded.
3. `startup-tree` -- root task structure was inspected.
4. `workspace-rules` -- `AGENTS.md` / `AGENTS.MD` and linked rules were read.
5. `soft-plan` -- a concrete `todo` plan exists.
6. `outcome-checklist-skill` -- `outcome-decision-checklist` was loaded before the outcome decision.
7. `outcome-decision` -- the intended `answer.outcome` was recorded.
8. `mutation-gates-or-readonly` -- every mutation is covered by `mutation_plan`, or the task is read-only/non-OK.
9. `self-review` -- `self-review-gate` was loaded and the six self-review items were completed.
10. `pre-answer-validation` -- refs, outcome, side effects, and exact final message were checked immediately before answer.

Each completion needs a short note and concrete evidence. Evidence should name task files, rules, tool results, side-effect paths, or an explicit not-applicable reason.

Do not complete a checkpoint early. If a later checkpoint becomes invalid because of new evidence or a new mutation, update the normal gates first, then continue from the accurate state.

## Answer Rule

In strict mode, final answer is blocked until every required checklist item is complete. If a blocker prevents completion, record the accurate non-OK `outcome`, complete only the applicable no-mutation checkpoints, and answer with that same non-OK outcome.
