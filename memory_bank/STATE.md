# Project State: BitGN-PI

> Note: This file tracks compact project status. Keep it under 150 lines; compress old details into concise summaries.

---

## 1. Delivery Snapshot

| Attribute | Value |
|-----------|-------|
| Active Task IDs | W3A-W3G planned |
| Next Checkpoint | Implement Wave 3 Native Environment and session scheduler redesign before the dev score loop |
| Blockers | None|

---

## 2. Known Issues / Tech Debt

| Date | Issue | Priority | Status |
|------|-------|----------|--------|
| 2026-05-18 | Strict APM dual-branch startup was not applied; user approved keeping current git layout as-is. | Low | Accepted |
| 2026-05-18 | BitGN RPC layer is initially Python because no suitable npm/TypeScript BitGN client was found during kickoff. | Medium | Planned |
| 2026-05-18 | Pi OAuth setup completed for `pi-1`, `pi-2`, and `pi-3`; `pi-4` and `pi-5` remain unauthenticated. Auth phase is verified for all five profiles. | Medium | Expected |
| 2026-05-18 | Full dev session baseline is blocked because `BITGN_API_KEY` is absent. Playground smokes for `t01`/`pi-2` and `t02`/`pi-3` passed with score `1.0`. | High | Blocked |
| 2026-05-18 | Stored profile status is not sufficient live-auth proof: `pi-2` returned usage-limit/quota errors and `pi-3` returned invalidated OAuth token errors. | High | Partially resolved |
| 2026-05-19 | Direct minimal Pi live check confirms `pi-2` responds successfully and `pi-3` fails with invalidated OAuth token. | High | Retired |
| 2026-05-19 | User confirmed `pi-3` will not be restored; active harness defaults and docs now use `pi-2` only. | High | Accepted |
| 2026-05-20 | Runtime architecture principles fixed: separate task/harness planes, harness-owned lazy skills, hook-enforced procedural gates, and no agent-visible facade/proxy layer. | High | Accepted |
| 2026-05-22 | Native Environment concept accepted: the solver should see a task workspace, while BitGN transport/proxy/remote-local details stay in the harness plane. | High | Planned |
| 2026-05-22 | Parallelism concept changed: session concurrency is independent of profile count; default `5` sessions on the primary healthy profile, with standby profiles for quota/auth failover. | High | Planned |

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
- The inherited `verification` skill is used whole for the first baseline.
- The agent-visible task interface must be native Pi tools, not shell commands or a `bitgn` CLI wrapper.
- Dependency installation is approved.
- Pi Coding Agent `0.75.1` is installed locally through npm.
- Five project-local Pi profiles exist at `.pi/profiles/pi-1` through `.pi/profiles/pi-5`; each uses an ignored `auth.json`.
- `pi-1`, `pi-2`, and `pi-3` have stored OpenAI Codex OAuth credentials, but only `pi-2` is active.
- `npm run profiles:auth-phase -- pi-N` reaches the OpenAI Codex OAuth URL for all five profiles.
- Native Pi harness now has Python BitGN proxy, native PCM tools, todo, runtime template, session runner, `playground-suite`, single active profile `pi-2`, watchdog/retry, and audit validation.
- Live playground smoke: `t01` through `pi-2`, trial `vm2-Lx924L4tGPCJPvYgMz5eZhLUnDE`, score `1.0`, audit at `logs/runtime/2026-05-18T16-17-51-188Z_playground_t01_pi-2_12664813/audit.jsonl`.
- Live post-isolation playground smoke: `t02` through `pi-3`, trial `vm2-Lx94GUEyiGvLpBwKc4W9KPqSuxL`, score `1.0`, audit at `logs/runtime/2026-05-18T16-34-40-960Z_playground_attempt1_t02_pi-3_1131b1a3/audit.jsonl`.
- Pi runtime AGENTS context is filtered to the per-trial workspace; audit validation flags parent-project AGENTS or skill context leaks.
- Live `playground-suite` smoke: `t01`/`pi-2` and `t02`/`pi-3` in parallel, score summary `2.000/2`, report at `logs/sessions/playground_suite-smoke_1779122534422.json`.
- Missing-answer retry is validated: `suite-missing-answer-retry` retried a `pi-2` no-answer audit failure on `pi-3` and recovered to score `1.0`.
- Provider-error surfacing is validated: `suite-provider-error-surfaced` records `pi-2` quota and `pi-3` auth failures as audit/provider errors instead of silent no-answer results.
- Older `npm run profile-health -- --since-minutes 1440` evidence reports `pi-2` as `quota`, `pi-3` as `auth`; the `pi-2` quota reset was `2026-05-18 23:02:22 CEST`.
- Direct live profile check on `2026-05-19`: `pi-2` returned `OK`; `pi-3` returned `Your authentication token has been invalidated. Please try signing in again.`
- Active profile policy as of `2026-05-19`: `pi-3` is retired; runs should use only `pi-2`.
- `--require-healthy-profiles` preflight blocks expensive runs while recent health is bad; current short-window health has no recent audit evidence until the next playground/session run.
- Runtime architecture principles as of `2026-05-20`: see `memory_bank/ARCHITECTURE.md` section "Philosophy / Decisions" before changing skills, task environment, proxies, or mutation/outcome gates.
- Native Environment target as of `2026-05-22`: move competition-critical harness instructions into the Pi Harness system prompt, remove BitGN/proxy/remote-local wording from agent-facing task context, and present tools compactly by plane.
- Parallelism target as of `2026-05-22`: one primary profile may run configurable concurrent sessions, default `5`; other profiles stay queued for quota/auth failover.
