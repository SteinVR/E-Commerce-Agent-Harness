# Install, Auth, CLI Runtime

## Зона ответственности

Этот файл отвечает за запуск Pi как CLI, default `opencode-go` runtime и legacy Codex-профили `pi-1` ... `pi-6`: где лежит auth, как выполнять login/status/doctor, как запускать Pi под конкретным Codex-профилем.

Raw upstream: [quickstart.md](upstream/quickstart.md), [usage.md](upstream/usage.md), [providers.md](upstream/providers.md), [settings.md](upstream/settings.md).

## Базовая установка

Upstream рекомендует npm-install:

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

В этом проекте глобальная установка не обязательна для harness-работы: локальный пакет уже закреплен в `package.json`, а бинарь берется из `node_modules/.bin/pi`.

Проверки:

```bash
set -a && source .env && set +a
npm run profiles:doctor
npm run profiles:status
```

Для legacy Codex-пути:

```bash
PI_PROVIDER=openai-codex npm run pi:profile -- pi-2 -- --version
```

## Проектный runtime

Текущий default provider: `opencode-go`, модель `deepseek-v4-pro`, auth через `OPENCODE_API_KEY` в окружении. Для него проектные `pi-*` профили не используются: harness работает через общий runtime id `opencode` под `.pi/opencode`.

Opencode runtime изолирует:

- `auth.json` -- runtime auth storage, при default path ключ берется из `OPENCODE_API_KEY`;
- `sessions/` -- Pi session files для opencode-сессий.

Старый Codex OAuth путь остается доступен через `PI_PROVIDER=openai-codex`. Только этот путь использует профили `.pi/profiles/pi-N`:

- `auth.json` -- OAuth credentials, должен оставаться ignored;
- `settings.json` -- Codex provider/model/thinking;
- `sessions/` -- Pi session files для конкретного профиля.

## Команды профилей

```bash
npm run profiles:status
npm run profiles:doctor
PI_PROVIDER=openai-codex npm run profiles:setup
PI_PROVIDER=openai-codex npm run profiles:auth-phase -- pi-2
PI_PROVIDER=openai-codex npm run profiles:login -- pi-2
PI_PROVIDER=openai-codex npm run pi:profile -- pi-2 -- --version
```

В default `opencode-go` режиме `profiles:status` печатает один runtime `opencode`, а `profiles:doctor` проверяет локальный Pi binary, `.pi/opencode` и наличие auth через env. `profiles:setup` нужен только для подготовки legacy Codex-профилей.

`profiles:auth-phase` только доказывает, что legacy Codex OAuth flow доходит до URL. Он не сохраняет credentials. Для реального Codex входа нужен `profiles:login`. Для default `opencode-go` логин не нужен, нужен `OPENCODE_API_KEY`.

## Как `pi:profile` изолирует запуск

`pi:profile` -- wrapper для legacy Codex-профилей. `profile_cli.ts` запускает локальный Pi binary с переменными:

```bash
PI_CODING_AGENT_DIR=.pi/profiles/pi-2
PI_CODING_AGENT_SESSION_DIR=.pi/profiles/pi-2/sessions
```

Это отличается от обычного `pi` из shell: обычный запуск может взять глобальный `~/.pi/agent`, глобальные extensions, глобальные skills и чужой auth. Для default `opencode-go` harness напрямую использует `.pi/opencode`; для Codex diagnostics используй профильный wrapper.

## CLI режимы, важные для проекта

- Interactive mode: ручная проверка профиля или поведения Pi.
- Print/JSON/RPC modes: полезны для внешних интеграций, но текущий BitGN harness использует SDK напрямую через `createAgentSession`.
- File arguments и prompt templates в обычном Pi существуют, но trial runner отключает prompt templates при отправке task prompt.

## Связи

- [03_sdk_embedding_session_runner.md](03_sdk_embedding_session_runner.md)
- [06_models_providers_settings.md](06_models_providers_settings.md)
- [08_bitgn_pi_integration_notes.md](08_bitgn_pi_integration_notes.md)
