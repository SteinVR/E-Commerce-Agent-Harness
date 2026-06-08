# W1E: Runtime Template And Prompt Assembly

## Notes

- Added `src/runtime_template/AGENTS.md` adapted from the inherited BitGN-Competition baseline.
- Added inherited `verification` skill under `src/runtime_template/.pi/skills/verification/SKILL.md`.
- Added explicit prompt assembly in `src/pi_harness/prompt_builder.ts`.
- Template README files were added for every new `src/` subdirectory.

## Verification Log

- Smoke test verifies the prompt names native tools and does not include old `bitgn <command>` examples.
- Live t01 audit recorded `prompt_assembled`, `session_resources`, and `system_prompt_t01.json`.

## Outcome

Done. The trial workspace template loads AGENTS.md, verification skill, and assembled user prompt.

## Self-Review

Checked that the template does not instruct the agent to use local shell/file tools for task data and that verification remains available as a skill.
