# BitGN-PI Integration Notes

## Зона ответственности

Этот файл фиксирует проектные выводы поверх Pi docs. Он не заменяет upstream reference; он говорит, как Pi должен использоваться именно в BitGN-PI.

## Архитектурная позиция

BitGN-PI использует Pi Coding Agent как programmable agent runtime. Pi не является solver-specific task API. Task API -- это native BitGN tools, зарегистрированные в Pi session как custom tools.

Слабое решение, которого надо избегать: дать агенту обычные Pi file/bash tools и попросить его запускать `bitgn` CLI. Это возвращает старую путаницу "локальная машина vs remote task runtime" и ломает проверяемую tool boundary.

## Текущий pipeline trial

1. Harness стартует или получает BitGN trial через hidden Python proxy.
2. Создается per-trial workspace из `src/runtime_template/`.
3. Pi session создается через SDK, не через subprocess.
4. ResourceLoader фильтрует AGENTS/skills до workspace-only.
5. В session включаются только BitGN native tools + `todo`.
6. Agent получает assembled task prompt.
7. Audit пишет prompt/resources/tools/events/results.
8. Успех засчитывается только через native `answer`.
9. Workspace чистится, snapshots/logs остаются.

## Что нельзя делать без отдельного решения

- Включать `bash`, built-in `read/write/grep/find/ls` как solver-facing tools.
- Загружать global/profile extensions в trial session.
- Разрешать skills из project root или `~/.pi`.
- Включать prompt templates для task prompt.
- Использовать `pi` CLI subprocess для trial solving вместо SDK только ради простоты.
- Менять provider/model и одновременно интерпретировать score regression как prompt/tool regression.

## Где смотреть код

| Область | Файлы |
|---------|-------|
| Session creation | `src/pi_harness/session_runner.ts` |
| Config/defaults | `src/pi_harness/config.ts`, `src/pi_harness/profile_config.ts` |
| Profile CLI/auth | `src/pi_harness/profile_cli.ts` |
| Native BitGN tools | `src/pi_extensions/bitgn_trial_tools/tools.ts` |
| Todo tool | `src/pi_extensions/todo/tools.ts` |
| Runtime instructions | `src/runtime_template/AGENTS.md`, `src/runtime_template/.pi/skills/verification/SKILL.md` |
| Audit validation | `src/pi_harness/audit_validator.ts` |

## Review checklist для Pi-related changes

- Active tools не содержат local shell/file tools.
- `session_resources` не содержит parent-project или user-global paths.
- `answer` остается единственным successful completion path.
- Provider/auth failures не превращаются в silent no-answer.
- Tool result text короткий, structured `details` достаточно информативны для audit.
- Любой local skill read ограничен workspace `.pi/skills`.
- New docs/examples не ссылаются на latest API без проверки against installed `0.75.1`.

## Связи

- [README.md](README.md)
- [02_sessions_runtime_context.md](02_sessions_runtime_context.md)
- [04_extensions_custom_tools.md](04_extensions_custom_tools.md)
- [07_events_rpc_json_logs.md](07_events_rpc_json_logs.md)

