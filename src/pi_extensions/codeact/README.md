# codeact/

## Script Graph
```text
tools.ts -> ../../pi_harness/codeact_gate.ts
```

## Scripts
- `tools.ts` -- CodeAct-preview `run_solver` and `commit_solution` custom tools.

## Contract

`run_solver` validates and stores a dry-run JSON proposal. `commit_solution` is the only commit-capable CodeAct path and replays the proposal through the shared outcome, mutation_plan, mutation, and answer gates.
