# Project State: BitGN-PI

> Note: This file tracks compact project status. Keep it under 150 lines; compress old details into concise summaries.

---

## 1. Delivery Snapshot

| Attribute | Value |
|-----------|-------|
| Active Task IDs | ECOM runtime migration |
| Next Checkpoint | Run focused ECOM smoke/typecheck, then run full `bitgn/ecom1-dev` baseline with `BITGN_API_KEY` and `OPENCODE_API_KEY` loaded from `.env` |
| Blockers | None known |

---

## 2. Known Issues / Tech Debt

None known.

---

## 3. Current Facts

- Default runtime is `opencode` at `.pi/opencode`; `deepseek-v4-pro` remains the current model target for live runs.
- Legacy `openai-codex` is still available through `PI_PROVIDER=openai-codex`, with fallback profile order `pi-3`, `pi-2`, `pi-1`.
- Harness modes are `standard`, `strict`, and `codeact-preview`; each reattaches its own prompt, skills, and tool plane at session start.
- `standard` and `strict` use the native `answer` path; `codeact-preview` uses the validated `commit_solution` proposal/commit flow.
- `session-smoke` is the current lightweight smoke path and now uses normal runs instead of the deprecated sandbox path.
- Current public command surface is `benchmark`, `session`, `session-smoke`, `submit`, `probe-session`, and `profile-health`.
- Live mode verification on `2026-06-08` passed on `t01` for all three harness modes with `deepseek-v4-pro`.
- The active harness prompt/skills split is centralized in the mode router; do not merge the three mode bundles back together.
- Historical notes are archived in logs and completed specs/tasks; this file only keeps live state.
- System is migrating to ECOM-only: runtime tool plane is `ecom_*`, default benchmark is `bitgn/ecom1-dev`, and PAC compatibility is intentionally not preserved.

---

## 4. Architecture Deviations

| Date | Area | Deviation | Reason |
|------|------|-----------|--------|
| 2026-05-18 | APM startup git layout | Keep existing `main` branch/history instead of independent `main`/`dev` histories. | User explicitly chose "as-is". |
