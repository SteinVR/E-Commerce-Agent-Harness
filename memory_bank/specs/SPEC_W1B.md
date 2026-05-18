# SPEC W1B: Pi Environment And Auth Profiles

## Goal

Install Pi Coding Agent locally and create a reproducible five-profile OAuth setup for ChatGPT/Codex authorization.

## Scope

- Local npm environment with `@earendil-works/pi-coding-agent`.
- Local Python environment declaration for BitGN RPC work.
- Five independent Pi profile directories: `pi-1` through `pi-5`.
- Commands to initialize, inspect, doctor, start OAuth auth phase, and run real login for each profile.

## Contracts

- Pi profile selection must be environment-based via `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR`.
- OAuth token files live at `.pi/profiles/{profile}/auth.json`.
- OAuth token files are ignored by git.
- Profile commands must not require a global Pi install.
- Auth phase verification must reach the OpenAI Codex OAuth URL for each profile without storing credentials.

## Ready Interfaces

- `npm run profiles:setup`
- `npm run profiles:status`
- `npm run profiles:doctor`
- `npm run profiles:auth-phase -- pi-1`
- `npm run profiles:login -- pi-1`
- `npm run profiles:login-all`
- `npm run pi:profile -- pi-1 -- <pi args>`

## Verification

- `npm install`
- `uv sync`
- `npm run typecheck`
- `npm run profiles:doctor`
- `npm run profiles:auth-phase -- pi-1` through `pi-5`

## Definition Of Done

- Local Pi binary resolves from `node_modules/.bin/pi`.
- Five profile directories are initialized.
- Profile auth files are writable and ignored.
- OAuth callback port is available before login starts.
- All five profiles can reach auth phase independently.
