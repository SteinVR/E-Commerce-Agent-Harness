# Events, RPC, JSON, Logs

## Зона ответственности

Этот файл отвечает за Pi event stream, RPC/JSON modes и то, как BitGN-PI превращает session events в audit logs.

Raw upstream: [rpc.md](upstream/rpc.md), [json.md](upstream/json.md), [sdk.md](upstream/sdk.md), [session-format.md](upstream/session-format.md).

## Event types, которые важны для harness

Pi session emits:

- `agent_start`, `agent_end`;
- `turn_start`, `turn_end`;
- `message_start`, `message_update`, `message_end`;
- `tool_execution_start`, `tool_execution_update`, `tool_execution_end`;
- `queue_update`;
- `compaction_start`, `compaction_end`;
- `auto_retry_start`, `auto_retry_end`;
- `extension_error`.

`session_runner.ts` подписывается на `session.subscribe()` и пишет компактные audit events. Для tool events сохраняются tool name, args/result, duration и error flag. Для message events сохраняются role, stopReason, errorMessage, text summary и diagnostics.

## Completion detection

Harness считает trial answered, когда:

- пришел `tool_execution_end` для `answer` без error;
- или audit log уже содержит successful answer после settle.

Это лучше, чем доверять финальному assistant text. В BitGN completion должен быть side effect через native `answer`.

## Provider error detection

`providerErrorFromMessage()` смотрит на assistant `message_end`:

- `stopReason === "error"`;
- `errorMessage`;
- diagnostics error message.

Если provider error есть и `answer` не был успешно вызван, trial падает с этой ошибкой. Это нужно, чтобы quota/auth/runtime/server/model failures не выглядели как обычный no-answer и не закрывались через `endTrial`.

## RPC/JSON modes

Upstream Pi умеет:

- RPC mode через stdin/stdout JSON protocol;
- JSON event stream mode через `pi --mode json`.

BitGN-PI сейчас не запускает Pi subprocess для trial solving. Он использует SDK напрямую. RPC/JSON docs все равно полезны как reference по event schemas и для внешней диагностики.

Пример ручной диагностики профиля:

```bash
npm run pi:profile -- pi-2 -- --mode json "List files" 2>/dev/null | jq -c 'select(.type == "message_end")'
```

## Audit expectations

Для нормального trial audit должен показывать:

- `trial_start`;
- `prompt_assembled`;
- `session_resources`;
- `active_tools`;
- Pi lifecycle/message/tool events;
- native BitGN `tool_call` / `tool_result`;
- successful `answer`;
- `audit_validation`.

Если нет `session_resources`, нельзя доказать context isolation. Если нет `active_tools`, нельзя доказать, что shell/local tools не попали agent-visible surface.

Если trial нельзя безопасно закрыть, audit пишет `trial_closure_skipped`, а session/session-smoke report сохраняет outcome как `closed=false` с closure reason, audit path, scheduler attempts и Pi session state fields. Такие строки нужны для диагностики и не являются сабмитом.

## Связи

- [02_sessions_runtime_context.md](02_sessions_runtime_context.md)
- [03_sdk_embedding_session_runner.md](03_sdk_embedding_session_runner.md)
- [04_extensions_custom_tools.md](04_extensions_custom_tools.md)
- [08_bitgn_pi_integration_notes.md](08_bitgn_pi_integration_notes.md)
