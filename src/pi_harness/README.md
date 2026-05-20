# Pi Harness

Project-local Pi setup, OAuth profile management, orchestration, audit logging, and Pi session execution live here.

## Script Graph
```text
cli.ts
├── bitgn_proxy_client.ts -> ../bitgn_proxy/server.py
├── session_runner.ts -> ../pi_extensions/*/tools.ts
├── profile_rotation.ts
├── audit_log.ts
├── audit_validator.ts
├── prompt_builder.ts
├── session_submission.ts
├── runtime_workspace.ts -> ../runtime_template/
├── profile_cli.ts -> profile_config.ts
└── config.ts -> profile_config.ts
```

## Scripts
- `cli.ts` -- user-facing `benchmark`, `playground`, `playground-suite`, `session`, `submit`, `probe-session`, and `profile-health` commands.
- `session_runner.ts` -- creates per-trial workspaces, starts Pi sessions, exposes native tools plus whitelisted local skill reads, filters loaded AGENTS context to the workspace, and writes audit artifacts.
- `bitgn_proxy_client.ts` -- typed JSONL client for the hidden Python BitGN proxy.
- `profile_rotation.ts` -- round-robin profile selection, grouping, and auth/quota/stall failure classification.
- `audit_log.ts` -- prompt, tool, session, and context audit writer under `logs/runtime/`.
- `audit_validator.ts` -- focused audit checks for prompt/resource proof, workspace-only context loading, forbidden tool exposure, and answer completion.
- `prompt_builder.ts` -- explicit user prompt assembly for trial agents.
- `session_submission.ts` -- guards official session submission until every trial has a valid outcome and clean audit.
- `runtime_workspace.ts` -- copies the committed native-tool runtime template into per-trial workspaces.
- `profile_cli.ts` -- profile setup, OAuth status, login, auth-phase, and direct `pi` wrapper commands.
- `profile_config.ts` -- profile paths and model/provider defaults.

Profiles are stored under `.pi/profiles/pi-1` through `.pi/profiles/pi-5`.
Each profile has its own `PI_CODING_AGENT_DIR`, `settings.json`, `sessions/`, and ignored `auth.json`.
The active harness default is `pi-2` only. `pi-3` is retired and must not be part of normal runs.

Useful commands:

```bash
npm run benchmark
npm run playground -- --task-id t01 --profile pi-2
npm run playground-suite -- --run-name dev-keyless-sweep-pi2 --parallel 1
npm run playground-suite -- --run-name dev-keyless-sweep-pi2 --parallel 1 --require-healthy-profiles --health-since-minutes 240
npm run session -- --run-name dev-pi2 --parallel 1
npm run session -- --run-name dev-pi2 --parallel 1 --require-healthy-profiles --health-since-minutes 240
npm run submit -- --run-id <run_id>
npm run profile-health -- --since-minutes 1440
npm run profile-health -- --since-minutes 240 --fail-on-unhealthy
npm run profiles:setup
npm run profiles:status
npm run profiles:doctor
npm run profiles:auth-phase -- pi-1
npm run profiles:login -- pi-1
npm run profiles:login-all
npm run pi:profile -- pi-1 -- --version
```

`profiles:auth-phase` starts the OpenAI Codex OAuth flow far enough to create and print the login URL, then exits without storing credentials. Actual authorization is done with `profiles:login` or `profiles:login-all`.
