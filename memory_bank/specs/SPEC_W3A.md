# SPEC W3A: Native Environment Prompt

## Goal

Make the solver's prompt experience match the Native Environment concept: the agent sees a task workspace and competition-relevant operating rules, not BitGN transport, proxy, remote/local mechanics, or implementation exceptions.

## Scope

- Pi Harness system prompt.
- Trial user prompt assembly.
- Runtime template AGENTS.md.
- Agent-facing tool and capability wording.
- Prompt hygiene audit checks and focused tests.

Out of scope: skill loader mechanics, procedural gate enforcement, and scheduler behavior. Those belong to W3B-W3D.

## Pipeline

1. Define the exact agent-facing prompt contract for the task workspace model.
2. Move competition-critical harness instructions out of runtime AGENTS.md and into the Pi Harness system prompt.
3. Keep trial AGENTS.md authoritative for task-specific environment rules.
4. Present capabilities by plane in prompt text: task workspace tools, harness tools, and skills.
5. Remove agent-facing wording about BitGN transport, proxy mechanics, remote/local split, and local skill-file exceptions.
6. Add prompt hygiene validation for generated system/user prompt artifacts.

## Contracts

| Interface | Location | Owner |
|-----------|----------|-------|
| Native Environment prompt contract | `src/pi_harness/prompt_builder.ts`, `src/runtime_template/AGENTS.md` | W3A |
| Prompt hygiene audit rules | `src/pi_harness/audit_validator.ts` | W3A |

## Ready Interfaces

Agent-facing prompt must use this model:

```text
You are working in a task workspace.
Task workspace tools operate on task files and task state.
Harness tools support solving and verification but are not task data.
Skills are available through the harness when relevant.
Submit the task through answer.
```

Forbidden in agent-facing task context:

```text
BitGN proxy
remote environment
local exception
whitelisted local skill
native BitGN tools
local workspace only contains
```

## Verification

- `npm run typecheck`
- Targeted prompt-builder smoke/test.
- Audit validator fixture proving forbidden prompt wording is caught.
- Inspect one generated `system_prompt_*.json` artifact or test fixture for Native Environment wording.

## Definition Of Done

- Pi Harness system prompt is competition-specific.
- Runtime AGENTS.md contains task-runtime behavior only, not harness mechanics.
- Tool/capability wording is compact and plane-based.
- Agent-facing prompt does not expose proxy, transport, remote/local mechanics, or skill-file path exceptions.
- Prompt hygiene is covered by automated validation.
