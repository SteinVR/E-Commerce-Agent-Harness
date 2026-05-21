# Models, Providers, Settings

## Зона ответственности

Этот файл отвечает за model/provider selection, auth storage, settings merge и версионные caveats между installed package и latest docs.

Raw upstream: [providers.md](upstream/providers.md), [models.md](upstream/models.md), [custom-provider.md](upstream/custom-provider.md), [settings.md](upstream/settings.md), [sdk.md](upstream/sdk.md).

## Текущие defaults проекта

Кодовая точка: `src/pi_harness/profile_config.ts` и `src/pi_harness/config.ts`.

| Поле | Значение |
|------|----------|
| Provider | `openai-codex` |
| Default model | `gpt-5.4-mini` |
| Default thinking | `xhigh` |
| OAuth callback | `127.0.0.1:1455` |
| Default profiles for harness | `pi-2` |
| Project package | `@earendil-works/pi-coding-agent@0.75.1` |

## Auth resolution

Upstream `AuthStorage` resolution priority:

1. runtime API key override;
2. stored credentials in `auth.json`;
3. environment variables;
4. fallback resolver for custom provider keys.

В проекте используется profile-specific path:

```typescript
const authStorage = AuthStorage.create(profileAuthPath(profileId));
const modelRegistry = ModelRegistry.create(authStorage);
```

Это значит: не подсовывай глобальный `~/.pi/agent/auth.json` в harness runs. Иначе профильная диагностика станет бессмысленной.

## Settings

Pi settings могут быть global и project-local; nested objects merge-ятся. В профилях BitGN-PI `settings.json` создается шаблоном:

```json
{
  "defaultProvider": "openai-codex",
  "defaultModel": "gpt-5.4-mini",
  "defaultThinkingLevel": "xhigh",
  "enableInstallTelemetry": false
}
```

Harness config может переопределять:

- `PI_MODEL`;
- `PI_THINKING`;
- `PI_PROFILES`;
- `PI_PROFILE_GROUPS`;
- `TRIAL_TIMEOUT_MS`;
- `STALL_TIMEOUT_MS`;
- `MAX_RETRIES`.

## Custom models/providers

Upstream поддерживает `models.json` и provider registration через extension API. Для BitGN-PI это можно использовать только после отдельного design decision:

- custom provider меняет latency/error semantics;
- auth resolution становится сложнее;
- audit и profile-health должны классифицировать новые ошибки.

Без сильной причины лучше держать `openai-codex` и текущую profile model.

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

