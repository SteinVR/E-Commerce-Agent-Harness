# Pi Agents Documentation

Локальная карта по Pi Coding Agent для BitGN-PI. Здесь два слоя:

- рабочие файлы верхнего уровня -- связанная документация по зонам ответственности;
- `upstream/` -- скачанный официальный Markdown-снимок из `earendil-works/pi`.

## Карта

| Файл | Зона ответственности |
|------|----------------------|
| [00_sources_and_snapshot.md](00_sources_and_snapshot.md) | Источники, версия снимка, лицензия, правила обновления. |
| [01_install_auth_cli_profiles.md](01_install_auth_cli_profiles.md) | Установка Pi, CLI, OAuth, проектные профили `pi-N`. |
| [02_sessions_runtime_context.md](02_sessions_runtime_context.md) | Жизненный цикл сессии, workspace, AGENTS/skills context, compaction. |
| [03_sdk_embedding_session_runner.md](03_sdk_embedding_session_runner.md) | SDK-слой, `createAgentSession`, как BitGN harness встраивает Pi. |
| [04_extensions_custom_tools.md](04_extensions_custom_tools.md) | Custom tools, extensions API, BitGN-native tool surface. |
| [05_skills_prompts_packages.md](05_skills_prompts_packages.md) | Skills, prompt templates, packages, runtime template policy. |
| [06_models_providers_settings.md](06_models_providers_settings.md) | Providers, models, settings, auth storage, pinned/local version caveats. |
| [07_events_rpc_json_logs.md](07_events_rpc_json_logs.md) | Event stream, RPC/JSON modes, audit-log mapping. |
| [08_bitgn_pi_integration_notes.md](08_bitgn_pi_integration_notes.md) | Проектные правила интеграции Pi с BitGN и текущие ограничения. |

## Быстрые маршруты

- Меняешь авторизацию или профили: [01](01_install_auth_cli_profiles.md) -> [06](06_models_providers_settings.md).
- Меняешь запуск агента или isolation: [03](03_sdk_embedding_session_runner.md) -> [02](02_sessions_runtime_context.md) -> [08](08_bitgn_pi_integration_notes.md).
- Меняешь/добавляешь solver-facing tool: [04](04_extensions_custom_tools.md) -> [07](07_events_rpc_json_logs.md) -> [08](08_bitgn_pi_integration_notes.md).
- Трогаешь AGENTS.md, skills или prompt assembly: [05](05_skills_prompts_packages.md) -> [02](02_sessions_runtime_context.md).
- Разбираешь audit/runtime logs: [07](07_events_rpc_json_logs.md) -> [02](02_sessions_runtime_context.md).

## Локальный статус

- Проект закреплен на `@earendil-works/pi-coding-agent@0.75.1`.
- На момент снимка npm latest был `0.75.4`; официальный docs-снимок взят с upstream `main`.
- Активный профиль harness по умолчанию -- `pi-2`. `pi-3` в текущем состоянии проекта retired.
- Runtime agent должен видеть native BitGN tools, а не shell/локальный filesystem как способ доступа к task data.

## Сырой upstream

Сырые официальные docs лежат в [upstream/](upstream/). Их лучше не править руками: обновлять целиком, а проектные выводы держать в файлах верхнего уровня.

