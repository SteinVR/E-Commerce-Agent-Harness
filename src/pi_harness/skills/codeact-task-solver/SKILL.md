---
name: codeact-task-solver
description: "CodeAct-preview proposal workflow. Use to build and validate a structured proposal before commit_solution applies side effects."
use-conditions: "Load in codeact-preview mode before run_solver and commit_solution."
version: "1"
source: "bitgn-pi-harness"
---

# CodeAct Task Solver

CodeAct preview separates solving from committing.

Use task workspace read tools to gather evidence. Then produce one strict JSON proposal through `run_solver`. Do not call native mutation or answer tools in this mode; `commit_solution` is the only commit path.

The skill name is exactly `codeact-task-solver`. Do not use `codeact`, `codeact-preview`, or `pi` as skill names.

## Non-Negotiables

- Task data comes only from task workspace tools.
- `run_solver` is a dry-run proposal plane. It does not read task files and does not mutate task state.
- No side effects happen before a validated proposal.
- `commit_solution` replays the proposal through the shared outcome, mutation_plan, mutation, and final-answer policy path.
- Stale proposals must be regenerated.
- Proposal self-review is required before commit.

## Proposal Shape

Submit a JSON object with:

- `outcome`: one of the five allowed outcome codes.
- `message`: final answer message.
- `refs`: task workspace paths that support the answer.
- `checks`: an object with exactly these six keys: `security`, `docs_consistency`, `exactness`, `scope`, `capability`, `record_flags`. Each value must be `{ "status": "clear" | "blocked" | "not_applicable", "evidence": "..." }`.
- `changes`: exact side effects for `OUTCOME_OK`, or an empty array for read-only/non-OK.
- `self_review`: `{ "completed": true, "evidence": "..." }`.

For each write change include `path`, `content`, and `if_match_sha256`. For each delete change include `path`. Every change must also include `purpose`, `authority`, `scope`, `required_by`, `expected_state_change`, and non-empty `evidence_refs`.

## Commit

Call `commit_solution` with the latest `proposal_id` returned by `run_solver`. If the workspace was mutated after the proposal, commit is blocked as stale. If self-review is missing or the proposal omits required policy evidence, commit is blocked.

If the correct result is non-OK, submit a proposal with that non-OK outcome and no changes. `commit_solution` will record the outcome and answer without task mutations.
