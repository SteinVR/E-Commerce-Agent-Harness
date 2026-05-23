# Codex CLI Harness

Модульная карта официального OpenAI Codex CLI Harness и выводы для BitGN-PI.

Здесь `Codex CLI` рассматривается не как набор команд терминала, а как агентный harness: локальный runtime, который собирает контекст, запускает модельный цикл, исполняет инструменты, применяет политики доступа, пишет историю и отдает события наружу через CLI/TUI/app-server.

## Карта

| Файл | Зона ответственности |
|------|----------------------|
| [00_sources_snapshot.md](00_sources_snapshot.md) | Источники, upstream-снимок, границы достоверности. |
| [01_system_map.md](01_system_map.md) | Общая архитектура crates/modules и поток управления. |
| [02_agent_loop_core.md](02_agent_loop_core.md) | Core loop: thread, session, turn, model call, tool results, termination. |
| [03_context_prompt_layer.md](03_context_prompt_layer.md) | Prompt/context layer: AGENTS.md, environment context, skills/plugins instructions, compaction. |
| [04_cli_tui_exec_surfaces.md](04_cli_tui_exec_surfaces.md) | User-facing surfaces: interactive TUI, non-interactive exec/review, CLI command router. |
| [05_tools_exec_sandbox_permissions.md](05_tools_exec_sandbox_permissions.md) | Tool execution, shell/apply_patch, approvals, permissions, sandbox backends. |
| [06_protocol_events_sessions_rollout.md](06_protocol_events_sessions_rollout.md) | Protocol, event stream, rollout/session persistence, status model. |
| [07_config_auth_models.md](07_config_auth_models.md) | Config layering, auth, model/provider selection, service/runtime settings. |
| [08_skills_mcp_plugins_apps.md](08_skills_mcp_plugins_apps.md) | Skills, MCP servers, connectors/apps, plugins, dynamic tools. |
| [09_app_server_remote_control.md](09_app_server_remote_control.md) | App-server, daemon, remote-control, automation-facing API. |
| [10_bitgn_pi_harness_translation.md](10_bitgn_pi_harness_translation.md) | Что стоит переносить в BitGN-PI, а что переносить опасно. |

## Быстрые маршруты

- Нужно понять, где живет агентный цикл: [01](01_system_map.md) -> [02](02_agent_loop_core.md) -> [06](06_protocol_events_sessions_rollout.md).
- Меняется prompt/runtime template: [03](03_context_prompt_layer.md) -> [08](08_skills_mcp_plugins_apps.md) -> [10](10_bitgn_pi_harness_translation.md).
- Меняются инструменты, hooks, outcome gates или sandbox: [05](05_tools_exec_sandbox_permissions.md) -> [06](06_protocol_events_sessions_rollout.md) -> [10](10_bitgn_pi_harness_translation.md).
- Нужна automation/API интеграция: [09](09_app_server_remote_control.md) -> [06](06_protocol_events_sessions_rollout.md) -> [07](07_config_auth_models.md).
- Нужна связь с текущим Pi harness: [10](10_bitgn_pi_harness_translation.md) -> [../pi_agents/README.md](../pi_agents/README.md) -> [../../src/pi_harness/README.md](../../src/pi_harness/README.md).

## Главная мысль

Codex CLI Harness держится на разделении зон:

- **UI/entrypoint** принимает пользовательские команды, но не должен владеть агентной логикой.
- **Core/session loop** владеет состоянием thread/session/turn и решает, что отправить модели и что делать с ответом.
- **Tool/sandbox layer** выполняет побочные эффекты и применяет политики.
- **Protocol/event layer** делает runtime наблюдаемым и встраиваемым.
- **Context layer** собирает модельно-видимую среду, включая инструкции проекта и доступные capability.

Для BitGN-PI это важнее буквального копирования CLI. Нужен не "такой же терминал", а такой же дисциплинированный harness: один агентный цикл, явные инструменты, отдельная task-plane среда, проверяемые события и жесткие границы между solver-facing интерфейсом и транспортом соревнования.

