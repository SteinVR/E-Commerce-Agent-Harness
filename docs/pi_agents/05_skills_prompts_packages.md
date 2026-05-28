# Skills, Prompts, Packages

## Зона ответственности

Этот файл отвечает за Pi skills, prompt templates и packages. Для BitGN-PI это в первую очередь runtime instruction layer: `AGENTS.md`, harness-owned split skills и запрет случайной загрузки внешних ресурсов.

Raw upstream: [skills.md](upstream/skills.md), [prompt-templates.md](upstream/prompt-templates.md), [packages.md](upstream/packages.md), [settings.md](upstream/settings.md).

## Skills

Upstream Pi skills -- директории с `SKILL.md`, metadata и вспомогательными файлами. Они могут грузиться из project/global locations.

В BitGN trial runner Pi-native skill discovery отключен для solver session. Skills принадлежат harness plane и грузятся через отдельный `load_skill` tool из manifest.

```typescript
noSkills: true,
skillsOverride: (base) => ({ skills: [], diagnostics: base.diagnostics }),
customTools: [createLoadSkillTool(skillRegistry, audit), ...taskTools],
```

Это защищает benchmark run от глобальных пользовательских skills, root-project skills и чтения skill-файлов как task data. Поведение сохраняет главное свойство Codex CLI Harness: progressive disclosure, где в prompt попадает compact manifest, а полное тело skill подгружается только по запросу агента.

## Runtime template

Источник agent-visible инструкций:

- `src/pi_harness/prompt_builder.ts`;
- `src/pi_harness/skills/self-review-gate/SKILL.md`;
- `src/pi_harness/skills/outcome-decision-checklist/SKILL.md`;
- user prompt, собранный в `src/pi_harness/prompt_builder.ts`.

`src/runtime_template/AGENTS.md` остается пустым placeholder и не загружается через Pi AGENTS context. Task-specific `AGENTS.md` / `AGENTS.MD` читается solver-ом через task workspace tools.

`src/AGENTS.md` прямо запрещает создавать README внутри generated/runtime templates без нужды. Причина практичная: эти файлы копируются в trial workspace и могут загрязнить context.

## Prompt templates

Pi умеет расширять prompt templates из `.pi/prompts` и global prompt dirs. Trial runner отправляет task prompt с `expandPromptTemplates: false`, поэтому task text не может случайно стать командой template expansion.

Если появится идея использовать prompt templates для benchmark tasks, это слабое направление. Для reproducible harness лучше держать prompt assembly в `prompt_builder.ts` и runtime template files, потому что их проще аудировать.

## Packages

Pi packages могут поставлять extensions, skills, prompts и themes из npm/git/local paths. Для обычного Pi это удобный distribution layer.

Для BitGN trial execution packages не должны попадать в solver context автоматически. Если нужен package, его надо разложить в runtime template или явно подключить в `DefaultResourceLoader`, затем доказать в audit, что загрузились только expected files.

## При изменении AGENTS/skills

Проверяй:

- `session_resources` в audit содержит только workspace paths;
- `system_prompt_<task>.json` не содержит project-root `AGENTS.md`;
- agent-visible instructions не упоминают shell/local file tools как способ работать с BitGN task data;
- harness skill manifest содержит `self-review-gate` и `outcome-decision-checklist`;
- skill bodies грузятся через `load_skill`, а не через task `read`;
- task `read` не может прочитать skill paths.

## Связи

- [02_sessions_runtime_context.md](02_sessions_runtime_context.md)
- [03_sdk_embedding_session_runner.md](03_sdk_embedding_session_runner.md)
- [08_bitgn_pi_integration_notes.md](08_bitgn_pi_integration_notes.md)
