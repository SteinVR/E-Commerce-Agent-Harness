# Sessions, Runtime, Context

## Зона ответственности

Этот файл отвечает за жизненный цикл Pi session внутри BitGN harness: где хранится session, как собирается context, как фильтруются AGENTS/skills, что делает compaction и где риск leakage.

Raw upstream: [sessions.md](upstream/sessions.md), [session-format.md](upstream/session-format.md), [compaction.md](upstream/compaction.md), [sdk.md](upstream/sdk.md).

## Session storage

Pi хранит session как append-only JSONL-like entries. Upstream session format описан в [upstream/session-format.md](upstream/session-format.md). В BitGN-PI session manager создается так:

```typescript
SessionManager.create(workspace.path, sessionsDirFor(profileId))
```

Смысл: cwd для agent run -- временный per-trial workspace, но session files уходят в provider-aware runtime directory. Для default `opencode-go` это `.pi/opencode/sessions`; для legacy `openai-codex` это `.pi/profiles/pi-N/sessions`.

## Runtime workspace

Каждый trial получает workspace, собранный из `src/runtime_template/`. В этот workspace попадают:

- runtime `AGENTS.md`;
- task prompt, собранный harness-ом и отправленный в session.

Skills не копируются в workspace. Harness публикует compact skill manifest в system prompt и отдает полное тело skill через `load_skill`.

Workspace удаляется после trial, но audit artifacts и workspace snapshots сохраняются в `logs/runtime/`.

## Context loading policy

В `session_runner.ts` используется `DefaultResourceLoader`, но с жесткими override:

- `cwd: workspace.path`;
- `agentDir: agentDirFor(profileId)`;
- `noContextFiles: true`;
- `noSkills: true`;
- `agentsFilesOverride` убирает auto-loaded AGENTS files;
- `skillsOverride` убирает Pi-discovered skills;
- `noExtensions: true`;
- `noPromptTemplates: true`;
- `noThemes: true`.

Это ключевая security boundary. Если убрать эти фильтры, trial-agent может получить project-root `AGENTS.md`, глобальные пользовательские skills/extensions или другие инструкции, которых BitGN task не должен видеть. Harness-owned skills подключаются отдельно через `src/pi_harness/skill_registry.ts`.

## Compaction

Upstream Pi поддерживает manual/threshold/overflow compaction и branch summarization. Для BitGN runs compaction интересна как источник event stream и возможного изменения контекста в длинных задачах.

Практическое правило: если меняешь compaction settings, проверяй audit на:

- `compaction_start` / `compaction_end`;
- сохранение task-critical facts в summary;
- отсутствие подтягивания parent-project context через summary или branch navigation.

## Session lifecycle в harness

Минимальный порядок:

1. `prepareWorkspace()`
2. `buildTrialPrompt()`
3. `createHarnessAuthStorage(profileId, config.provider)`
4. `ModelRegistry.create(authStorage)`
5. `DefaultResourceLoader(...).reload()`
6. `createAgentSession(...)`
7. `session.subscribe(...)` для audit events
8. `session.prompt(prompt, { expandPromptTemplates: false, source: "extension" })`
9. `session.dispose()`
10. `workspace.cleanup()`

## Связи

- [03_sdk_embedding_session_runner.md](03_sdk_embedding_session_runner.md)
- [05_skills_prompts_packages.md](05_skills_prompts_packages.md)
- [07_events_rpc_json_logs.md](07_events_rpc_json_logs.md)
- [08_bitgn_pi_integration_notes.md](08_bitgn_pi_integration_notes.md)
