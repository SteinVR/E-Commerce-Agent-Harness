# SDK Embedding And Session Runner

## Зона ответственности

Этот файл отвечает за Pi SDK как библиотеку, не как interactive CLI. Это главный слой для BitGN-PI, потому что harness запускает агента через `createAgentSession()`.

Raw upstream: [sdk.md](upstream/sdk.md), [extensions.md](upstream/extensions.md), [session-format.md](upstream/session-format.md).

## Основные SDK объекты

| Объект | Роль в BitGN-PI |
|--------|------------------|
| `AuthStorage` | Читает provider credentials: `OPENCODE_API_KEY` для `.pi/opencode` или OAuth/API-key credentials для legacy Codex profiles. |
| `ModelRegistry` | Находит built-in/custom models и проверяет доступность через auth storage. |
| `SettingsManager` | Подмешивает runtime/profile/project settings. |
| `DefaultResourceLoader` | Находит AGENTS, skills, extensions, prompt templates, themes. В trial runner сильно ограничен. |
| `SessionManager` | Хранит session entries под active runtime/profile. |
| `createAgentSession` | Создает `AgentSession` с моделью, tools, context и event stream. |
| `AgentSession` | Принимает prompt, стримит events, управляет abort/dispose. |

## Как это собрано в проекте

Кодовая точка: `src/pi_harness/session_runner.ts`.

Главные параметры `createAgentSession()`:

```typescript
const agentDir = agentDirFor(profileId);
const sessionsDir = sessionsDirFor(profileId);

await createAgentSession({
  cwd: workspace.path,
  agentDir,
  model,
  thinkingLevel: config.thinkingLevel as never,
  authStorage,
  modelRegistry,
  resourceLoader,
  settingsManager,
  sessionManager: SessionManager.create(workspace.path, sessionsDir),
  customTools,
  tools: toolNames,
  sessionStartEvent: { type: "session_start", reason: "startup" },
});
```

Важное: `tools` задается списком имен custom tools. Если добавить custom tool, но забыть его имя в `tools`, агент его не увидит.

## Prompt delivery

Для trial prompt используется:

```typescript
session.prompt(prompt, {
  expandPromptTemplates: false,
  source: "extension",
});
```

`expandPromptTemplates: false` нужен, чтобы BitGN task text не интерпретировался как `/prompt-template` или похожая команда. Это правильная защита от случайного пересечения task data с Pi command surface.

## Watchdog

Harness держит два timeout:

- `TRIAL_TIMEOUT_MS` -- общий потолок trial;
- `STALL_TIMEOUT_MS` -- нет session events слишком долго.

Оба значения в competition-mode не должны быть ниже baseline `BitGN-Competition`: 20 минут на trial. При timeout вызывается `session.abort()`, затем trial классифицируется через audit/error path. Если меняешь event subscription или tool streaming, проверяй, что watchdog по-прежнему видит активность.

## Не использовать SDK слепо

Upstream examples обычно показывают удобный default loader. Для BitGN это слабое решение: default discovery может подхватить глобальные extensions/skills/context. В trial runner нужен явно ограниченный `ResourceLoader`, иначе нарушается isolation.

## Связи

- [02_sessions_runtime_context.md](02_sessions_runtime_context.md)
- [04_extensions_custom_tools.md](04_extensions_custom_tools.md)
- [07_events_rpc_json_logs.md](07_events_rpc_json_logs.md)
