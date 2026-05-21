# Install, Auth, CLI Profiles

## Зона ответственности

Этот файл отвечает за запуск Pi как CLI и за проектную модель профилей `pi-1` ... `pi-5`: где лежит auth, как выполнять login/status/doctor, как запускать Pi под конкретным профилем.

Raw upstream: [quickstart.md](upstream/quickstart.md), [usage.md](upstream/usage.md), [providers.md](upstream/providers.md), [settings.md](upstream/settings.md).

## Базовая установка

Upstream рекомендует npm-install:

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

В этом проекте глобальная установка не обязательна для harness-работы: локальный пакет уже закреплен в `package.json`, а бинарь берется из `node_modules/.bin/pi`.

Проверки:

```bash
npm run profiles:doctor
npm run pi:profile -- pi-2 -- --version
```

## Проектные профили

Профили живут под `.pi/profiles/pi-N` и изолируют:

- `auth.json` -- OAuth/API-key credentials, должен оставаться ignored;
- `settings.json` -- default provider/model/thinking;
- `sessions/` -- Pi session files для конкретного профиля.

Текущий проектный факт: нормальные runs используют `pi-2`; `pi-3` retired из-за invalidated OAuth token и не должен попадать в обычную ротацию.

## Команды профилей

```bash
npm run profiles:setup
npm run profiles:status
npm run profiles:doctor
npm run profiles:auth-phase -- pi-2
npm run profiles:login -- pi-2
npm run pi:profile -- pi-2 -- --version
```

`profiles:auth-phase` только доказывает, что OAuth flow доходит до URL. Он не сохраняет credentials. Для реального входа нужен `profiles:login`.

## Как `pi:profile` изолирует запуск

`profile_cli.ts` запускает локальный Pi binary с переменными:

```bash
PI_CODING_AGENT_DIR=.pi/profiles/pi-2
PI_CODING_AGENT_SESSION_DIR=.pi/profiles/pi-2/sessions
```

Это отличается от обычного `pi` из shell: обычный запуск может взять глобальный `~/.pi/agent`, глобальные extensions, глобальные skills и чужой auth. Для воспроизводимости harness-проверок используй профильный wrapper.

## CLI режимы, важные для проекта

- Interactive mode: ручная проверка профиля или поведения Pi.
- Print/JSON/RPC modes: полезны для внешних интеграций, но текущий BitGN harness использует SDK напрямую через `createAgentSession`.
- File arguments и prompt templates в обычном Pi существуют, но trial runner отключает prompt templates при отправке task prompt.

## Связи

- [03_sdk_embedding_session_runner.md](03_sdk_embedding_session_runner.md)
- [06_models_providers_settings.md](06_models_providers_settings.md)
- [08_bitgn_pi_integration_notes.md](08_bitgn_pi_integration_notes.md)

