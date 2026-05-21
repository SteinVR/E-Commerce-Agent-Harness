# Sources And Snapshot

## Зона ответственности

Этот файл отвечает за происхождение локальной Pi-документации: откуда скачано, на какой версии зафиксировано, какие файлы считаются raw upstream и как обновлять снимок.

## Официальные источники

- Pi docs: <https://pi.dev/docs/latest>
- Upstream repository: <https://github.com/earendil-works/pi>
- Upstream docs directory: <https://github.com/earendil-works/pi/tree/main/packages/coding-agent/docs>
- npm package: <https://www.npmjs.com/package/@earendil-works/pi-coding-agent>

## Снимок

| Поле | Значение |
|------|----------|
| Snapshot date | 2026-05-20 |
| Upstream branch | `earendil-works/pi@main` |
| Upstream commit | `b8326ca93598baaf6222ab6b3922963f859edfe3` |
| Project package | `@earendil-works/pi-coding-agent@0.75.1` |
| npm latest at snapshot time | `0.75.4` |
| Local raw directory | [upstream/](upstream/) |
| Upstream license copy | [upstream/LICENSE.upstream](upstream/LICENSE.upstream) |

Версионное замечание: рабочий проект использует `0.75.1`, а официальный latest-docs снимок соответствует upstream `main`. Если при изменениях всплывает API-расхождение, приоритет у установленных TypeScript-типов из `node_modules/@earendil-works/pi-coding-agent`, а не у текста latest-документации.

## Что скачано

Raw upstream files:

- Start here: [upstream/index.md](upstream/index.md), [upstream/quickstart.md](upstream/quickstart.md), [upstream/usage.md](upstream/usage.md), [upstream/providers.md](upstream/providers.md), [upstream/settings.md](upstream/settings.md), [upstream/keybindings.md](upstream/keybindings.md), [upstream/sessions.md](upstream/sessions.md), [upstream/compaction.md](upstream/compaction.md)
- Customization: [upstream/extensions.md](upstream/extensions.md), [upstream/skills.md](upstream/skills.md), [upstream/prompt-templates.md](upstream/prompt-templates.md), [upstream/themes.md](upstream/themes.md), [upstream/packages.md](upstream/packages.md), [upstream/models.md](upstream/models.md), [upstream/custom-provider.md](upstream/custom-provider.md)
- Reference/programmatic usage: [upstream/session-format.md](upstream/session-format.md), [upstream/sdk.md](upstream/sdk.md), [upstream/rpc.md](upstream/rpc.md), [upstream/json.md](upstream/json.md), [upstream/tui.md](upstream/tui.md)
- Platform setup/development: [upstream/windows.md](upstream/windows.md), [upstream/termux.md](upstream/termux.md), [upstream/tmux.md](upstream/tmux.md), [upstream/terminal-setup.md](upstream/terminal-setup.md), [upstream/shell-aliases.md](upstream/shell-aliases.md), [upstream/development.md](upstream/development.md)
- Navigation manifest: [upstream/docs.json](upstream/docs.json)
- Images: [upstream/images/](upstream/images/)

## Правило обновления

Обновляй `upstream/` целиком, затем пересматривай файлы верхнего уровня. Не смешивай raw upstream edits и проектные заметки в одном файле.

Минимальная проверка после обновления:

```bash
npm view @earendil-works/pi-coding-agent version dist-tags --json
git ls-remote https://github.com/earendil-works/pi.git refs/heads/main
find docs/pi_agents -maxdepth 3 -type f | sort
rg -n "TODO|FIXME|0\\.75\\." docs/pi_agents
```

## Связи

- [README.md](README.md)
- [06_models_providers_settings.md](06_models_providers_settings.md)
- [08_bitgn_pi_integration_notes.md](08_bitgn_pi_integration_notes.md)

