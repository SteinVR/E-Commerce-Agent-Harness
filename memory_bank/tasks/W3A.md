# W3A: Native Environment Prompt

## Notes

- Planned task. See `memory_bank/specs/SPEC_W3A.md`.
- Owns all prompt-facing work for the Native Environment concept:
  - Pi Harness system prompt,
  - runtime AGENTS.md cleanup,
  - user prompt assembly wording,
  - task/harness/skills tool-plane wording,
  - prompt hygiene audit and tests.
- This task exists because prompt changes must be handled as one coherent feature, not split across unrelated implementation tasks.

## Verification Log

- `npm run typecheck` passed.
- `npm run test:smoke` passed.
- Prompt-builder smoke covers the monolithic Native Environment system prompt, task workspace user prompt wording, and forbidden prompt wording detection.
- Audit validator fixture proves forbidden Native Environment wording is reported.

## Outcome

Done.

- Added monolithic Native Environment system prompt assembly in `src/pi_harness/prompt_builder.ts`.
- Session runner now installs the monolithic system prompt directly on the Pi session, disables runtime AGENTS/skills context appending, logs `system_prompt_assembled`, and saves the system prompt artifact.
- Trial user prompt no longer exposes benchmark/transport wording and uses task workspace wording.
- Runtime template `AGENTS.md` no longer carries the inherited harness instructions.
- Agent-facing tool labels, descriptions, and prompt snippets now use task workspace wording.
- Prompt hygiene validation catches forbidden wording: BitGN proxy, remote environment wording, local skill exceptions, native BitGN tool wording, and `.pi/skills` exposure.

## Self-Review

Completed.

- Re-read changed prompt, session, audit, runtime template, tool wording, smoke test, and README changes.
- Checked W3A spec compliance against goal, scope, pipeline, ready interface, verification, and DoD.
- Found current runtime already includes `outcome`; kept W3A aligned with that contract by listing `outcome` as a task workspace tool and preserving outcome/final-validation audit expectations.
- No unresolved W3A issues found. W3B still owns harness-owned lazy skill loading; W3C still owns the broader procedural gate contract.
