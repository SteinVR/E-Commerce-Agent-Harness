# Project State: BitGN-PI

> Note: This file tracks compact project status. Keep it under 150 lines; compress old details into concise summaries.

---

## 1. Delivery Snapshot

| Attribute | Value |
|-----------|-------|
| Active Task IDs | W1C next |
| Next Checkpoint | Implement Python BitGN proxy for HarnessService and PCM runtime operations |
| Blockers | None |

---

## 2. Known Issues / Tech Debt

| Date | Issue | Priority | Status |
|------|-------|----------|--------|
| 2026-05-18 | Strict APM dual-branch startup was not applied; user approved keeping current git layout as-is. | Low | Accepted |
| 2026-05-18 | BitGN RPC layer is initially Python because no suitable npm/TypeScript BitGN client was found during kickoff. | Medium | Planned |
| 2026-05-18 | Pi OAuth is complete for `pi-1`, `pi-2`, and `pi-3`; `pi-4` and `pi-5` remain unauthenticated. Auth phase is verified for all five profiles. | Medium | Expected |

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
- `pi-1`, `pi-2`, and `pi-3` are authenticated with stored OpenAI Codex OAuth credentials.
- `npm run profiles:auth-phase -- pi-N` reaches the OpenAI Codex OAuth URL for all five profiles.
