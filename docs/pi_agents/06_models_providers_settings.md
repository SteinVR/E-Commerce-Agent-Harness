# Models, Providers, Settings

## Зона ответственности

Этот файл отвечает за model/provider selection, auth storage, settings merge и версионные caveats между installed package и latest docs.

Raw upstream: [providers.md](upstream/providers.md), [models.md](upstream/models.md), [custom-provider.md](upstream/custom-provider.md), [settings.md](upstream/settings.md), [sdk.md](upstream/sdk.md).

## Текущие defaults проекта

Кодовая точка: `src/pi_harness/profile_config.ts` и `src/pi_harness/config.ts`.

| Поле | Значение |
|------|----------|
| Provider | `opencode-go` |
| Default model | `deepseek-v4-pro` |
| Default thinking | `xhigh` |
| Auth | `OPENCODE_API_KEY` environment variable |
| Legacy fallback | `PI_PROVIDER=openai-codex`, model `gpt-5.4-mini`, OAuth callback `127.0.0.1:1455` |
| Default runtime id | `opencode` under `.pi/opencode` |
| Codex fallback profiles | `pi-3,pi-2,pi-1` under `.pi/profiles/` |
| Project package | `@earendil-works/pi-coding-agent@0.75.1` |

## Auth resolution

Upstream `AuthStorage` resolution priority:

1. runtime API key override;
2. stored credentials in `auth.json`;
3. environment variables;
4. fallback resolver for custom provider keys.

В проекте используется provider-aware auth helper:

```typescript
const authStorage = createHarnessAuthStorage(profileId, provider);
const modelRegistry = ModelRegistry.create(authStorage);
```

Для `opencode-go` helper использует `.pi/opencode/auth.json`, а `AuthStorage` берет ключ из `OPENCODE_API_KEY`, поэтому перед harness runs нужно загрузить `.env` в окружение. `pi-*` профили для opencode не создаются и не перебираются.

Для `openai-codex` helper использует legacy shared Codex auth wrapper поверх `.pi/profiles/pi-N/auth.json`. Это значит: не подсовывай глобальный `~/.pi/agent/auth.json` в harness runs. Иначе Codex-профильная диагностика станет бессмысленной.

## Settings

Pi settings могут быть global и project-local; nested objects merge-ятся. В default `opencode-go` режиме harness задает provider/model/thinking через config и использует общий runtime root `.pi/opencode`; отдельных `pi-*` profile settings для opencode нет.

В legacy Codex fallback `profiles:setup` создает `.pi/profiles/pi-N/settings.json` шаблоном:

```json
{
  "defaultProvider": "openai-codex",
  "defaultModel": "gpt-5.4-mini",
  "defaultThinkingLevel": "xhigh",
  "enableInstallTelemetry": false
}
```

Harness config может переопределять:

- `PI_PROVIDER`;
- `PI_MODEL`;
- `PI_THINKING`;
- `PI_PROFILES` (только для `PI_PROVIDER=openai-codex`);
- `PI_PROFILE_GROUPS` (только для `PI_PROVIDER=openai-codex`);
- `TRIAL_TIMEOUT_MS`;
- `STALL_TIMEOUT_MS`;
- `MAX_RETRIES`.

## Custom models/providers

Upstream поддерживает `models.json` и provider registration через extension API. Для BitGN-PI это можно использовать только после отдельного design decision:

- custom provider меняет latency/error semantics;
- auth resolution становится сложнее;
- audit и profile-health должны классифицировать новые ошибки.

Без сильной причины лучше держать текущий `opencode-go` default и переключаться на `openai-codex` только как fallback/diagnostic path.

## Версионный риск

Локальный package: `0.75.1`. Upstream latest docs на момент снимка: `0.75.4` / `main`.

Если пример из docs не typecheck-ится, не чинить проект вокруг latest docs. Сначала проверить installed declarations:

```bash
rg -n "createAgentSession|DefaultResourceLoader|defineTool|AuthStorage" node_modules/@earendil-works/pi-coding-agent
npm run typecheck
```

## Связи

- [00_sources_and_snapshot.md](00_sources_and_snapshot.md)
- [01_install_auth_cli_profiles.md](01_install_auth_cli_profiles.md)
- [03_sdk_embedding_session_runner.md](03_sdk_embedding_session_runner.md)
