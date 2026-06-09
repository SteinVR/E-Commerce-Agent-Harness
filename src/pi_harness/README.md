# Pi Harness

Project-local Pi setup, provider/profile management, orchestration, audit logging, and Pi session execution live here.

## Script Graph
```text
cli.ts
├── bitgn_proxy_client.ts -> ../bitgn_proxy/server.py
├── session_scheduler.ts
├── trial_lifecycle.ts
├── outcome_report.ts
├── session_runner.ts -> ../pi_extensions/*/tools.ts
├── profile_rotation.ts
├── audit_log.ts
├── audit_validator.ts
├── prompt_builder.ts
├── harness_constraint_prompt.ts
├── harness_hard_policy_prompt.ts
├── code_act_v1_prompt.ts
├── skill_registry.ts -> skills/codeact-task-solver/SKILL.md + skills/{harness-constraint,harness-hard-policy,code-act-v1}/*/SKILL.md
├── session_submission.ts
├── runtime_workspace.ts -> ../runtime_template/
├── profile_cli.ts -> profile_config.ts
└── config.ts -> profile_config.ts
```

## Scripts
- `cli.ts` -- user-facing `benchmark`, `session`, `session-smoke`, `submit`, `probe-session`, and `profile-health` commands.
- `session_scheduler.ts` -- session-count job queue with default five-way concurrency, retry events, and recoverable infrastructure/profile standby failover.
- `trial_lifecycle.ts` -- closure-safety rules that prevent `endTrial` after failed or unsafe attempts.
- `outcome_report.ts` -- scored and left-open outcome attribution, legacy report serialization, run-centric `logs/runs/<report-id>/` indexes, and trial-result audit appenders.
- `session_runner.ts` -- creates per-trial workspaces, starts Pi sessions, installs the native system prompt, exposes task workspace and harness tools, and writes audit/session-state artifacts.
- `bitgn_proxy_client.ts` -- typed JSONL client for the hidden Python BitGN proxy.
- `provider_auth.ts` -- provider-aware auth storage selection for default OpenCode Go and legacy OpenAI Codex.
- `profile_rotation.ts` -- round-robin profile selection, grouping, and auth/quota/stall failure classification.
- `audit_log.ts` -- prompt, tool, session, and runtime audit writer under `logs/runtime/`.
- `audit_validator.ts` -- answer-only audit validation plus helpers for accepted answers and side-effect detection.
- `prompt_builder.ts` -- mode-specific system prompt and explicit user prompt assembly for trial agents.
- `skill_registry.ts` -- loads mode-specific harness-owned skill manifests and bodies for `load_skill`.
- `session_submission.ts` -- guards official session submission until every trial has a valid outcome and clean audit.
- `runtime_workspace.ts` -- copies the committed native-tool runtime template into per-trial workspaces.
- `profile_cli.ts` -- profile setup, status, doctor, legacy Codex login/auth-phase, and direct `pi` wrapper commands.
- `profile_config.ts` -- profile paths and model/provider defaults.

The default provider is `opencode-go` with model `deepseek-v4-pro`; auth comes from `OPENCODE_API_KEY` in the environment. It uses one shared runtime under `.pi/opencode`; it does not use `pi-*` profiles.
Legacy Codex profiles are stored under `.pi/profiles/pi-1` through `.pi/profiles/pi-6`.
Each Codex profile has its own `PI_CODING_AGENT_DIR`, `settings.json`, `sessions/`, and ignored `auth.json`.
Set `PI_PROVIDER=openai-codex` to use the legacy Codex path with model `gpt-5.4-mini`.
Legacy Codex profile runtime auth uses shared Codex auth by default (`PI_SHARED_CODEX_AUTH=1`): the harness reads the mapped Codex `auth.json` instead of creating a separate PI OAuth grant. Default mapping is `pi-1 -> ~/.codex`, `pi-2 -> ~/.codex-profiles/1`, `pi-3 -> ~/.codex-profiles/2`, then `pi-4..pi-6 -> ~/.codex-profiles/3..5`. Override a profile with `PI_CODEX_HOME_PI_2=/path/to/codex-home`, or set `PI_SHARED_CODEX_AUTH=0` to use local PI OAuth.
With `PI_PROVIDER=openai-codex`, `profiles:setup` writes `.pi/profiles/pi-N/models.json` with the legacy `openai-codex.apiKey` shell command that reads the access token from the mapped Codex profile.
The active Codex fallback order is `pi-3`, `pi-2`, `pi-1`. `pi-3` is the primary profile; `pi-2` and then `pi-1` are standby failover profiles.

Useful commands:

```bash
npm run benchmark
npm run session-smoke -- --mode standard --task-id t01
npm run session-smoke -- --mode strict --index 1
npm run session-smoke -- --mode codeact-preview --run-name codeact-smoke --parallel 1
npm run session -- --run-name dev-pi3
npm run session -- --mode strict --run-name dev-pi3 --parallel 2
npm run session -- --run-name dev-pi3 --parallel 1 --require-healthy-profiles --health-since-minutes 240
npm run submit -- --run-id <run_id>
npm run submit -- --run-id <run_id> --force-submit
npm run profile-health -- --since-minutes 1440
npm run profile-health -- --since-minutes 240 --fail-on-unhealthy
npm run profiles:status
npm run profiles:doctor
PI_PROVIDER=openai-codex npm run profiles:setup
PI_PROVIDER=openai-codex npm run profiles:auth-phase -- pi-1
PI_PROVIDER=openai-codex npm run profiles:login -- pi-1
PI_PROVIDER=openai-codex npm run profiles:login-all
PI_PROVIDER=openai-codex npm run pi:profile -- pi-1 -- --version
```

With shared auth enabled, legacy `profiles:login` runs `codex login` against the mapped `CODEX_HOME`; `profiles:auth-phase` is disabled because it would create a separate PI OAuth grant. With `PI_SHARED_CODEX_AUTH=0`, `profiles:auth-phase` starts the PI-local OpenAI Codex OAuth flow far enough to create and print the login URL, then exits without storing credentials.

`session-smoke` and `session` default to `--parallel 5`. With default `opencode-go`, this is one shared runtime id (`opencode`) running multiple sessions, not profile fan-out. With `PI_PROVIDER=openai-codex`, the first configured profile is the primary profile; later configured profiles are standby resources used after recoverable profile/infrastructure failures such as auth, quota, runtime/server, or stall failures.

Harness modes:

- `standard` -- native-tool flow with the `harness-constraint` prompt/skill bundle.
- `strict` -- native-tool flow with the `harness-hard-policy` prompt/skill bundle plus the ordered `checklist` tool.
- `codeact-preview` -- ECOM inspection/command native tools with the `code-act-v1` bundle plus shared `codeact-task-solver`; commit replays through shared policy gates.

The active mode is recorded in audit logs, system prompt artifacts, and session reports as `harness_mode`.

`endTrial` is guarded by closure safety: the harness closes a trial only after an accepted answer, clean audit validation, and no provider/profile/runtime error. Unsafe attempts are left open, emit `trial_closure_skipped`, remain in session/session-smoke reports as `closed=false`, preserve Pi session state artifacts, and block run submission.
