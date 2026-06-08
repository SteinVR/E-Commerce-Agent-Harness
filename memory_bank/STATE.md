# Project State: BitGN-PI

> Note: This file tracks compact project status. Keep it under 150 lines; compress old details into concise summaries.

---

## 1. Delivery Snapshot

| Attribute | Value |
|-----------|-------|
| Active Task IDs | Wave 3.5 complete; W4A next |
| Next Checkpoint | Run full `bitgn/pac1-dev` dev session baseline with `BITGN_API_KEY` and `OPENCODE_API_KEY` loaded from local `.env` |
| Blockers | None known |

---

## 2. Known Issues / Tech Debt

| Date | Issue | Priority | Status |
|------|-------|----------|--------|
| 2026-05-18 | Strict APM dual-branch startup was not applied; user approved keeping current git layout as-is. | Low | Accepted |
| 2026-05-18 | BitGN RPC layer is initially Python because no suitable npm/TypeScript BitGN client was found during kickoff. | Medium | Planned |
| 2026-05-18 | Pi OAuth setup completed for `pi-1`, `pi-2`, and `pi-3`; extension profiles remain unauthenticated unless explicitly logged in. Auth phase was verified for the original five profiles. | Medium | Expected |
| 2026-05-18 | Stored profile status is not sufficient live-auth proof: `pi-2` returned usage-limit/quota errors and `pi-3` returned invalidated OAuth token errors. | High | Partially resolved |
| 2026-05-19 | Direct minimal Pi live check confirms `pi-2` responds successfully and `pi-3` fails with invalidated OAuth token. | High | Retired |
| 2026-05-19 | User confirmed `pi-3` would not be restored; active harness defaults and docs used `pi-2` only. | High | Superseded |
| 2026-05-27 | User changed active harness profile order to primary `pi-3`, standby `pi-2`, then standby `pi-1`. | High | Implemented |
| 2026-05-20 | Runtime architecture principles fixed: separate task/harness planes, harness-owned lazy skills, hook-enforced procedural gates, and no agent-visible facade/proxy layer. | High | Accepted |
| 2026-05-22 | Native Environment concept accepted: the solver should see a task workspace, while BitGN transport/proxy/remote-local details stay in the harness plane. | High | Implemented for W3A prompt layer |
| 2026-05-22 | Parallelism concept changed: session concurrency is independent of profile count; default `5` sessions on the primary healthy profile, with standby profiles for recoverable profile/infrastructure failover. | High | Implemented |
| 2026-05-23 | Trial lifecycle safety corrected: unsafe attempts must not call `endTrial` or submit the run; agent state artifacts and Pi session paths must be preserved for recovery. | High | Implemented |

---

## 3. Architecture Deviations

| Date | Area | Deviation | Reason |
|------|------|-----------|--------|
| 2026-05-18 | APM startup git layout | Keep existing `main` branch/history instead of creating independent `main`/`dev` histories. | User explicitly chose "as-is". |

---

## 4. Accumulated Context

Kickoff decisions:

- Project uses Pi Coding Agent (`@earendil-works/pi-coding-agent`).
- First success target is `>40/43` on `bitgn/pac1-dev`.
- Old AGENTS.md is used as one baseline file first, with only CLI tool references rewritten to native Pi tools.
- The inherited `verification` skill was used whole for the first baseline; Wave 3 split it into harness-owned `self-review-gate` and `outcome-decision-checklist` skills.
- The agent-visible task interface must be native Pi tools, not shell commands or a `bitgn` CLI wrapper.
- Dependency installation is approved.
- Pi Coding Agent `0.75.1` is installed locally through npm.
- Default runtime id is `opencode` at `.pi/opencode`; it uses `OPENCODE_API_KEY` and does not use `pi-*` profiles.
- Six legacy Codex profiles exist at `.pi/profiles/pi-1` through `.pi/profiles/pi-6`; each uses an ignored `auth.json`.
- Provider default as of `2026-06-08`: `opencode-go` with model `deepseek-v4-pro` and `OPENCODE_API_KEY`; legacy `openai-codex` with `gpt-5.4-mini` remains available through `PI_PROVIDER=openai-codex`.
- Current local legacy Codex status on `2026-05-28`: `pi-2` and `pi-3` have stored OpenAI Codex OAuth credentials; `pi-1`, `pi-4`, `pi-5`, and `pi-6` are not authenticated in project-local `.pi`. Codex fallback order remains `pi-3`, `pi-2`, `pi-1`.
- `npm run profiles:auth-phase -- pi-N` reaches the OpenAI Codex OAuth URL for the original five profiles; `pi-6` still needs auth-phase proof if it is promoted into active use.
- Native Pi harness now has Python BitGN proxy, native PCM tools, todo, runtime template, session runner, `playground-suite`, default `opencode` runtime, legacy Codex fallback profile order `pi-3`, `pi-2`, `pi-1`, watchdog/retry, and audit validation.
- Live playground smoke: `t01` through `pi-2`, trial `vm2-Lx924L4tGPCJPvYgMz5eZhLUnDE`, score `1.0`, audit at `logs/runtime/2026-05-18T16-17-51-188Z_playground_t01_pi-2_12664813/audit.jsonl`.
- Live post-isolation playground smoke: `t02` through `pi-3`, trial `vm2-Lx94GUEyiGvLpBwKc4W9KPqSuxL`, score `1.0`, audit at `logs/runtime/2026-05-18T16-34-40-960Z_playground_attempt1_t02_pi-3_1131b1a3/audit.jsonl`.
- Pi runtime AGENTS context is filtered to the per-trial workspace; audit validation flags parent-project AGENTS or skill context leaks.
- Live `playground-suite` smoke: `t01`/`pi-2` and `t02`/`pi-3` in parallel, score summary `2.000/2`, report at `logs/sessions/playground_suite-smoke_1779122534422.json`.
- Missing-answer retry is validated: `suite-missing-answer-retry` retried a `pi-2` no-answer audit failure on `pi-3` and recovered to score `1.0`.
- Provider-error surfacing is validated: `suite-provider-error-surfaced` records `pi-2` quota and `pi-3` auth failures as audit/provider errors instead of silent no-answer results.
- Older `npm run profile-health -- --since-minutes 1440` evidence reports `pi-2` as `quota`, `pi-3` as `auth`; the `pi-2` quota reset was `2026-05-18 23:02:22 CEST`.
- Direct live profile check on `2026-05-19`: `pi-2` returned `OK`; `pi-3` returned `Your authentication token has been invalidated. Please try signing in again.`
- Legacy Codex profile policy as of `2026-05-27`: primary `pi-3`; standby failover profiles in order `pi-2`, then `pi-1`.
- `--require-healthy-profiles` preflight blocks expensive runs while recent health is bad; current short-window health has no recent audit evidence until the next playground/session run.
- Runtime architecture principles as of `2026-05-20`: see `memory_bank/ARCHITECTURE.md` section "Philosophy / Decisions" before changing skills, task environment, proxies, or mutation/outcome gates.
- W3A Native Environment prompt layer complete as of `2026-05-23`: monolithic task-workspace system prompt is assembled in `prompt_builder.ts`, runtime AGENTS no longer carries inherited harness instructions, user prompt/tool wording avoids transport/proxy/remote-local/local-skill exceptions, and prompt hygiene audit catches forbidden terms.
- W3B Harness-owned skills complete as of `2026-05-23`: skills are exposed by compact manifest, loaded lazily through `load_skill`, split into `outcome-decision-checklist` and `self-review-gate`, and blocked from task-data `read`.
- W3C procedural gates complete as of `2026-05-23`: `outcome` records the decision, mutation tools are blocked until `OUTCOME_OK`, final answer outcome consistency is validated, and gate/final-validation events are audited.
- W3D session scheduler complete as of `2026-05-23`: `playground-suite` and `session` use session-count queueing, default concurrency `5`, `--parallel` override, primary-profile normal execution, standby activation on recoverable profile/infrastructure failure, and scheduler events in session reports.
- Post-W3D lifecycle correction as of `2026-05-23`: `endTrial` is guarded by closure-safe attempt checks; unsafe trials are left open with `trial_closure_skipped` audit events, Pi session state artifacts, and submission blocking.
- W3E integration smokes complete as of `2026-05-23`: `npm run typecheck`, `npm run test:smoke`, and live `npm run playground-suite -- --run-name w3e-live-tandem --parallel 2 t01 t02` passed. Live report `logs/sessions/playground_w3e-live-tandem_1779543904436.json` scored `2.000/2`, `answered=2/2`, `audit_ok=2/2`.
- W35B checklist extension complete as of `2026-05-24`: harness-owned `checklist` tool now seeds an ordered evidence-backed checklist, final-answer validation blocks incomplete checkpoints, and smoke/typecheck passed.
