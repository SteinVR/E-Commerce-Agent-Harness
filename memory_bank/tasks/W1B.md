# W1B: Pi Environment And Auth Profiles

## Notes

- User asked to install Pi Coding Agent, reach the authorization phase, and configure five auth profiles similar to Codex multi-profile setup in BitGN-Competition.
- Full OAuth completion is intentionally user-interactive; the automated check verifies that each profile reaches the OpenAI Codex auth URL phase.

## Verification Log

- `npm install` passed; local Pi CLI reports `0.75.1`.
- `uv sync` passed and created `.venv`.
- `npm run typecheck` passed.
- `npm run profiles:setup` initialized `pi-1` through `pi-5`.
- `npm run profiles:doctor` passed with provider `openai-codex` and callback port `1455`.
- `npm run profiles:auth-phase -- pi-1` through `pi-5` passed; each profile produced an OpenAI Codex OAuth URL.
- `npm run verify` passed.

## Outcome

Project now has a reproducible local Pi install, Python dependency environment, and five independent Pi auth profiles.

Actual OAuth completion is intentionally left to the user because it requires browser login. The login path is ready through:

- `npm run profiles:login -- pi-1`
- `npm run profiles:login-all`
