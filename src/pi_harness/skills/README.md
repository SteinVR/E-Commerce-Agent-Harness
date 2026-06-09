# Harness Skills

Harness-owned solver skill bodies live here. They are not copied into trial workspaces and cannot be read through task workspace tools.

## Script Graph
```text
codeact-task-solver/SKILL.md
harness-constraint/outcome-decision-checklist/SKILL.md
harness-constraint/self-review-gate/SKILL.md
harness-hard-policy/outcome-decision-checklist/SKILL.md
harness-hard-policy/self-review-gate/SKILL.md
code-act-v1/outcome-decision-checklist/SKILL.md
code-act-v1/self-review-gate/SKILL.md
```

## Files
- `codeact-task-solver/SKILL.md` -- shared CodeAct proposal workflow skill used by `codeact-preview`.
- `harness-constraint/outcome-decision-checklist/SKILL.md` -- standard-mode outcome selection guidance.
- `harness-constraint/self-review-gate/SKILL.md` -- standard-mode self-review guidance.
- `harness-hard-policy/outcome-decision-checklist/SKILL.md` -- strict-mode outcome selection guidance with checklist-driven PASS/FAIL steps.
- `harness-hard-policy/self-review-gate/SKILL.md` -- strict-mode self-review guidance with checklist-driven PASS/FAIL steps.
- `code-act-v1/outcome-decision-checklist/SKILL.md` -- codeact-preview outcome selection guidance before proposal/commit.
- `code-act-v1/self-review-gate/SKILL.md` -- codeact-preview self-review guidance before commit.

The active skill manifest is mode-specific. `standard` loads the `harness-constraint` bundle, `strict` loads the `harness-hard-policy` bundle, and `codeact-preview` loads the `code-act-v1` bundle plus the shared `codeact-task-solver` skill.
