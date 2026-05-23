# Config, Auth And Models

## Зона ответственности

Этот файл описывает слой конфигурации Codex Harness: config layering, profiles, auth storage, model/provider selection, feature flags and runtime requirements.

Кодовая зона upstream:

```text
codex-rs/config/src/
codex-rs/login/
codex-rs/chatgpt/
codex-rs/model-provider/
codex-rs/model-provider-info/
codex-rs/models-manager/
docs/config.md
docs/authentication.md
docs/example-config.md
```

## Config Layering

Codex config is not one flat file. Upstream has support for:

- user config;
- project/local config;
- named profiles;
- command-line overrides;
- managed requirements;
- feature flags;
- permissions profiles;
- MCP/plugin/skill config sections;
- app/desktop-specific values.

The harness rule: by the time a turn starts, the runtime needs one effective config snapshot. That snapshot should include where key values came from when provenance matters.

## Profiles

Profiles are a way to select a named config layer and runtime identity. They are not the same as OAuth accounts, but harnesses often combine the concepts:

- config profile controls model/provider/sandbox/settings;
- auth store controls credentials;
- runtime profile in BitGN-PI controls both Pi auth directory and model defaults.

BitGN-PI already uses `.pi/profiles/pi-N`. Keep the distinction explicit in docs and code:

- `pi-2` is an execution/auth profile;
- it may imply provider/model defaults;
- it is not a task identity visible to the solver.

## Auth

Upstream Codex supports login/logout/status flows and ChatGPT/API-key oriented auth paths. The exact auth implementation is provider-specific, but harness responsibilities are stable:

- store credentials outside committed files;
- expose login/status/doctor commands;
- classify auth errors separately from model/tool/solver failures;
- avoid leaking auth paths or tokens into model-visible prompt;
- allow automation to fail fast if auth is unhealthy.

For BitGN-PI:

- `.pi/profiles/*/auth.json` must remain ignored;
- health checks should distinguish `auth`, `quota`, `provider`, `stall`, `no-answer`;
- active profile policy belongs to harness config, not prompt text;
- retired profiles should not be silently used by scheduler.

## Model And Provider Selection

Codex resolves:

- model id;
- model provider;
- reasoning effort/summary settings;
- service tier;
- provider capabilities;
- model catalog and upgrades/migrations;
- provider-specific auth constraints.

Model choice affects prompt shape, available tools, reasoning behavior and token budgets. Treat it as a runtime contract, not as a casual CLI flag.

For BitGN-PI, the project target model is tied to competition performance and subscription auth. That means:

- model/provider defaults should be centralized;
- session reports should record model, effort and profile;
- profile failover should not accidentally change model semantics;
- experiments that change model/effort need separate run names.

## Permissions And Requirements Config

Upstream config includes permission profiles and managed requirements. This is important for enterprise/managed contexts, but the architectural idea is broader:

```text
config says what is allowed
runtime resolves effective policy
execution layer enforces it
events/audit reveal what happened
```

BitGN-PI can mirror this without implementing full Codex permissions TOML:

- harness config says which task tools are enabled;
- outcome gate says which mutations are allowed now;
- audit validator proves the allowed path was used;
- session submission refuses dirty/incomplete outcomes.

## Feature Flags

Codex has many features at different maturity levels. Feature flags let a runtime enable apps, plugins, memories, tool suggestions, etc. without hardwiring them into every session.

For BitGN-PI, feature flags should be conservative:

- default off for anything solver-facing;
- explicit run metadata when enabled;
- no hidden feature changing prompt/tool surface mid-run;
- no feature that bypasses task workspace tools for task data.

## Doctor And Health

`codex doctor` exists because local agent runtime depends on many things: install path, auth, config, sandbox, platform, updates.

BitGN-PI equivalent should remain first-class:

- `profiles:doctor`;
- `profile-health`;
- keyless/dev run preflight;
- proxy availability check;
- benchmark API availability check if key is configured;
- prompt/tool/audit validators.

Health checks should block expensive runs when they already know the run cannot succeed.

## Documentation Boundary

Do not document secrets, live tokens or personal account assumptions. Document:

- where auth files live;
- how to refresh/check them;
- which profile is currently active;
- what failure class means;
- how profile selection affects scheduling;
- where run metadata records the chosen values.

