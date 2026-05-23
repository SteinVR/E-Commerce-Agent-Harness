# Extensions And Custom Tools

## Зона ответственности

Этот файл отвечает за Pi extension API и custom tools, особенно за native BitGN tool surface, который видит trial-solving agent.

Raw upstream: [extensions.md](upstream/extensions.md), [sdk.md](upstream/sdk.md), [tui.md](upstream/tui.md).

## Extensions vs direct custom tools

Pi extensions могут регистрировать tools, commands, shortcuts, UI, event hooks и providers. Для обычного Pi это сильный механизм.

Для BitGN trial runner extensions намеренно выключены:

```typescript
new DefaultResourceLoader({
  noExtensions: true,
  noPromptTemplates: true,
  noThemes: true,
});
```

Solver-facing API добавляется напрямую через `customTools`. Это проще аудировать и не дает случайно загрузить глобальную extension из профиля пользователя.

## Tool definition shape

Pi custom tool создается через `defineTool()`:

```typescript
defineTool({
  name: "answer",
  label: "BitGN Answer",
  description: "Submit the final task answer...",
  promptSnippet: "answer: submit final answer/outcome/refs and finish the trial.",
  promptGuidelines: ["Call answer exactly once when the task is complete or must be refused."],
  parameters: Type.Object({ ... }),
  async execute(_id, params) {
    return {
      content: [{ type: "text", text: "OK" }],
      details: {},
      terminate: true,
    };
  },
});
```

Правило: `description`, `promptSnippet` и `promptGuidelines` -- часть поведения агента, а не косметика. При изменении инструмента обновляй все три, иначе prompt и implementation расходятся.

## Solver-Facing Tools

Текущий solver-facing набор:

- `context` -- canonical runtime time/context;
- `tree`, `list`, `read`, `search`, `find` -- task workspace inspection;
- `write`, `delete`, `mkdir`, `move` -- task workspace mutation;
- `outcome` -- records the procedural outcome decision before mutation;
- `answer` -- единственный успешный completion path;
- `load_skill` -- loads harness-owned skill bodies from the compact available-skills manifest;
- `todo` -- internal todo, не мутирует task files.

Эти имена намеренно похожи на file tools, но агент видит их как task workspace tools. Агент не должен видеть `bitgn` CLI wrapper и не должен получать обычные Pi `bash/read/write` для task data.

## Local path guard

Task workspace tools должны отвергать harness/local paths. Сейчас guard блокирует:

- project root paths;
- `.pi/skills`;
- `/.pi/skills`;
- вложенные `.pi/skills/` segments.

Guard не блокирует обычные task paths только из-за сегмента `workspaces`, например `/data/workspaces/report.txt` допустим. Исключений для skill files больше нет. Skills загружаются только через harness-plane `load_skill`.

## Checklist для нового solver-facing tool

1. Добавить tool через `defineTool`.
2. Добавить имя в `BITGN_TOOL_NAMES`, если tool относится к BitGN runtime.
3. Схему параметров описать через `typebox`, без loose `any`.
4. Аудировать `tool_call` и `tool_result`.
5. Вернуть короткий текстовый result и structured `details`.
6. Добавить local path rejection, если tool принимает path-like params.
7. Добавить promptSnippet/promptGuidelines.
8. Проверить, что `tools: toolNames` реально включает tool.
9. Обновить audit validator, если tool меняет completion или safety semantics.

## Связи

- [03_sdk_embedding_session_runner.md](03_sdk_embedding_session_runner.md)
- [07_events_rpc_json_logs.md](07_events_rpc_json_logs.md)
- [08_bitgn_pi_integration_notes.md](08_bitgn_pi_integration_notes.md)
