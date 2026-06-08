# SPEC W3B: Harness-Owned Skills

## Goal

Replace task-data skill reads with a harness-owned skill mechanism that is as close as practical to the Codex CLI Harness skill mechanism: compact manifest, agent-directed lazy loading, audit visibility, and no `.pi/skills` access through task workspace tools.

The compatibility target matters because the primary solver model is tuned for Codex CLI Harness behavior. PI must expose skills in the most native form available instead of inventing a visibly different workflow.

## Scope

- Skill manifest data model.
- Lazy skill loading mechanism.
- Codex CLI Harness compatibility review for manifest shape, load semantics, naming, and progressive-disclosure behavior.
- Split the inherited monolithic `verification` skill into two independent skills:
  - `self-review-gate`;
  - `outcome-decision-checklist`.
- Skill audit events.
- Removal of local skill passthrough from task-data `read`.
- Tests for skill loading and task/harness plane separation.

Out of scope: prompt wording for skill availability. W3A owns all prompt text; W3B provides the runtime interface and data.

## Pipeline

1. Inspect the Codex CLI Harness skill mechanism available to this project and define the closest PI-compatible runtime surface. Document any unavoidable differences in the task journal.
2. Define skill manifest fields: name, description, use conditions, version/source metadata, and skill body source.
3. Split the inherited `verification` skill content into two separate skills with distinct use conditions:
   - `self-review-gate`: used at the final self-review point before answer handoff.
   - `outcome-decision-checklist`: used before recording an outcome decision and before any mutation that depends on `OUTCOME_OK`.
4. Add harness-plane skill loading interface.
5. Ensure loaded skill bodies enter the agent context through the harness plane, not task-data tools.
6. Remove `.pi/skills/**` local read passthrough from task workspace `read`.
7. Record skill manifest and skill load events in audit.
8. Add tests for lazy load success, unknown skill failure, split-skill availability, and forbidden task-data skill reads.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Skill manifest and resolution | `src/pi_harness/skill_registry.ts` | W3B |
| Harness skill loader tool | `src/pi_extensions/harness_skills/tools.ts` | W3B |
| Session skill wiring | `src/pi_harness/session_runner.ts` | W3B |
| Skill audit events | `src/pi_harness/audit_log.ts` | W3B |
| Split skill source content | `src/pi_harness/skills/` | W3B |

## Ready Interfaces

Minimum runtime semantics:

```text
available_skills -> compact manifest in harness plane
load_skill(name) -> inject/read skill body through harness plane
read(path) -> task workspace file only
```

The manifest and loader should mirror Codex CLI Harness expectations wherever PI allows it: progressive disclosure, compact always-visible metadata, explicit agent-triggered load, and `SKILL.md`-style body content.

`read(".pi/skills/...")` and equivalent local skill paths must fail as task-data reads.

Default available skills must include separate entries for `self-review-gate` and `outcome-decision-checklist`. The old monolithic `verification` skill must not remain in the runtime template or default harness skill set.

## Verification

- `npm run typecheck`
- `npm run test:smoke`
- Targeted smoke for successful lazy skill load.
- Targeted smoke proving `self-review-gate` and `outcome-decision-checklist` are independently discoverable and loadable.
- Targeted smoke proving task `read` cannot read skill files.
- Audit fixture proving skill manifest/load events are recorded.

## Definition Of Done

- Skills are harness-owned resources.
- Skill exposure and loading are maximally compatible with Codex CLI Harness behavior, with documented deviations only where PI requires them.
- Skill loading is lazy and agent-directed.
- The inherited verification content is split into independent self-review and outcome-decision skills.
- Task-data tools cannot read skill files.
- Audit can prove which skills were available and loaded.
- The final workflow uses `self-review-gate` and `outcome-decision-checklist` at their distinct workflow points.
