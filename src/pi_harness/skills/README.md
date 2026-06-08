# Harness Skills

Harness-owned solver skill bodies live here. They are not copied into trial workspaces and cannot be read through task workspace tools.

## Script Graph
```text
self-review-gate/SKILL.md
outcome-decision-checklist/SKILL.md
strict-checklist/SKILL.md
codeact-task-solver/SKILL.md
```

## Files
- `self-review-gate/SKILL.md` -- final self-review guidance that uses `todo` for an explicit six-step review before `answer`, including accepted `mutation_plan` checks when side effects exist.
- `outcome-decision-checklist/SKILL.md` -- outcome-selection guidance for choosing and recording `outcome` before mutation planning or final answer.
- `strict-checklist/SKILL.md` -- strict-mode guidance for completing the ordered `checklist` tool checkpoints.
- `codeact-task-solver/SKILL.md` -- CodeAct-preview guidance for proposal validation and `commit_solution`.

The active skill manifest is mode-specific. `standard` exposes only outcome/self-review skills, `strict` adds `strict-checklist`, and `codeact-preview` adds `codeact-task-solver` while using the CodeAct tool plane.
