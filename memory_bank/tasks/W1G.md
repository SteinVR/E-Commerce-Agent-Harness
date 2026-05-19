# W1G: Authenticated Pi Session Startup Proof

## Notes

- `pi-2` and `pi-3` completed real `openai-codex` `gpt-5.4-mini` sessions using project-local auth storage.
- Runtime logs prove prompt assembly, resource loading, active tool allowlist, and tool calls.
- Runtime resource loading is filtered to the per-trial workspace so project-root AGENTS.md does not leak into trial-agent context.

## Verification Log

- `npm run profiles:status` shows `pi-1`, `pi-2`, and `pi-3` authenticated.
- Live audit: `logs/runtime/2026-05-18T16-17-51-188Z_playground_t01_pi-2_12664813/audit.jsonl`.
- Live post-isolation audit: `logs/runtime/2026-05-18T16-34-40-960Z_playground_attempt1_t02_pi-3_1131b1a3/audit.jsonl`.
- The audit includes `prompt_assembled`, `session_resources`, `active_tools`, native tool calls, `answer`, and `agent_end`.
- The post-isolation audit's `session_resources` has only the workspace AGENTS file and workspace verification skill.

## Outcome

Done. Authenticated profile startup and runtime observability are proven.

## Self-Review

Checked that the proof uses project-local `.pi/profiles/pi-2/auth.json` and `.pi/profiles/pi-3/auth.json`, not global auth.
