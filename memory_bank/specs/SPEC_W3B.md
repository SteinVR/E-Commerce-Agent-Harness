# SPEC W3B: Harness-Owned Skills

## Goal

Replace task-data skill reads with a harness-owned skill mechanism: compact manifest, lazy loading, audit visibility, and no `.pi/skills` access through task workspace tools.

## Scope

- Skill manifest data model.
- Lazy skill loading mechanism.
- Skill audit events.
- Removal of local skill passthrough from task-data `read`.
- Tests for skill loading and task/harness plane separation.

Out of scope: prompt wording for skill availability. W3A owns all prompt text; W3B provides the runtime interface and data.

## Pipeline

1. Define skill manifest fields: name, description, use conditions, version/source metadata.
2. Add harness-plane skill loading interface.
3. Ensure loaded skill bodies enter the agent context through the harness plane, not task-data tools.
4. Remove `.pi/skills/**` local read passthrough from task workspace `read`.
5. Record skill manifest and skill load events in audit.
6. Add tests for lazy load success, unknown skill failure, and forbidden task-data skill reads.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Skill manifest and resolution | `src/pi_harness/skill_registry.ts` | W3B |
| Harness skill loader tool | `src/pi_extensions/harness_skills/tools.ts` | W3B |
| Session skill wiring | `src/pi_harness/session_runner.ts` | W3B |
| Skill audit events | `src/pi_harness/audit_log.ts` | W3B |

## Ready Interfaces

Minimum runtime semantics:

```text
available_skills -> compact manifest in harness plane
load_skill(name) -> inject/read skill body through harness plane
read(path) -> task workspace file only
```

`read(".pi/skills/...")` and equivalent local skill paths must fail as task-data reads.

## Verification

- `npm run typecheck`
- `npm run test:smoke`
- Targeted smoke for successful lazy skill load.
- Targeted smoke proving task `read` cannot read skill files.
- Audit fixture proving skill manifest/load events are recorded.

## Definition Of Done

- Skills are harness-owned resources.
- Skill loading is lazy and agent-directed.
- Task-data tools cannot read skill files.
- Audit can prove which skills were available and loaded.
- Existing verification skill can still be used through the new mechanism.
