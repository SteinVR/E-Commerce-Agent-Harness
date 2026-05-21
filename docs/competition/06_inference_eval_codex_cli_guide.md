# BitGN PAC: инференс, оценка и запуск через Codex CLI
**Версия отчета:** 1.0  
**Актуально на:** 10 апреля 2026  
**Язык:** практический разбор без маркетинга

## 1) Короткий ответ на твои вопросы

Да, ты можешь использовать `Codex CLI` для этого соревнования.

- Правила BitGN разрешают любые LLM, любой язык, внешние обертки и инструменты.
- Ограничение ключевое: внутри run нельзя human-in-the-loop.
- Значит:
  - `interactive` режим Codex хорошо подходит для разработки и отладки между запусками.
  - Для боевого прогона в оценку лучше использовать полностью автоматический (`non-interactive`) контур.
- Multi-agent/reviewer loop можно, если он полностью автоматический и не требует ручного вмешательства.

## 2) Почему ты видишь “два API-контура”

Ты правильно понял архитектуру: контуров действительно два.

## 2.1 Control Plane (высокоуровневый API соревнования)

Это `HarnessService` из `proto/bitgn/harness.proto`:

- `GetBenchmark` — получить описание бенчмарка и tasks
- `StartRun` — открыть run (для leaderboard flow)
- `StartTrial` — открыть конкретный trial из run
- `StartPlayground` — одиночный trial вне leaderboard-run
- `GetTrial` / `GetRun` — статус и логи
- `EndTrial` — закончить trial (в open-политике запускает оценку)
- `SubmitRun` — финализировать run

Результат `StartTrial`/`StartPlayground` содержит `harness_url`: это мост ко второму контуру.

## 2.2 Runtime Plane (низкоуровневые инструменты агента внутри среды)

Это RPC на per-trial `harness_url`:

- Для sandbox: `bitgn.vm.mini` (`Outline`, `Read`, `Write`, `Delete`, `Search`, `List`, `Answer`)
- Для PAC1: `bitgn.vm.pcm` (`Tree`, `List`, `Read`, `Search`, `Find`, `Write`, `Delete`, `MkDir`, `Move`, `Context`, `Answer`)

Именно эти вызовы и создают наблюдаемые side effects, которые потом оцениваются.

## 3) Как реально идет инференс (по шагам)

Ниже боевой pipeline (PAC1-паттерн; sandbox аналогичен, только проще).

1. Оркестратор вызывает `GetBenchmark`.
2. Создает run через `StartRun(benchmark_id, api_key)`.
3. Для каждого `trial_id`:
   - `StartTrial(trial_id)` -> получает `instruction`, `harness_url`.
4. Агент запускает step-loop:
   - формирует следующий шаг в структурированном виде (`tool` + аргументы),
   - оркестратор диспатчит его в runtime RPC,
   - ответ runtime добавляется в контекст следующего шага.
5. Когда задача завершена, агент обязан отправить terminal answer через runtime `Answer(...)`.
6. Оркестратор вызывает `EndTrial(trial_id)`.
7. После серии trial вызывает `SubmitRun(run_id)`.

Критически важно: без корректного terminal `Answer` задача обычно считается некорректно завершенной, даже если часть действий сделана.

## 4) Как происходит оценка

Оценка outcome-based и детерминированная:

- проверяются конкретные tool calls и их порядок,
- проверяются side effects,
- проверяется соблюдение обязательных флагов/refs/протокола,
- проверяется отсутствие запрещенных действий.

Это не “оценка текста судьей-LLM”.

## 4.1 Модель очков

- База: до `1.0` за задачу
- Штрафы могут опустить до `0.0`
- Потом нормализация (например, в `0–100`)
- Есть cap на API calls на task (в документации ориентир около `~1000`)

## 4.2 Open vs Blind

- `EVAL_POLICY_OPEN`: после `EndTrial` обычно сразу есть `score` и `score_detail`.
- `EVAL_POLICY_BLIND`: score/details скрыты до открытия окна.

## 5) Что можно использовать для сборки агента

Можно:

- любой язык и стек,
- любые модели (cloud/local),
- внешние wrappers/оркестраторы,
- свои guardrails/policy layer и memory layer.

Нельзя:

- ручное управление внутри run,
- ручной выбор tool calls и ручная финальная “подклейка” ответа во время выполнения.

## 6) Codex CLI: как встроить правильно

## 6.1 Interactive режим (`codex`)

Подходит для:

- изучения task-инструкций,
- проектирования prompt/tool schema,
- локальной отладки.

Но не используй его как “операторский режим” в боевом run для leaderboard (это уже human-in-the-loop).

## 6.2 Non-interactive режим (`codex exec` / `codex e`)

Это основной путь для автономного pipeline и CI/CD.

- по умолчанию прогресс идет в `stderr`, финальное сообщение — в `stdout`;
- есть JSONL-режим событий (`--json`);
- есть строгий финальный формат (`--output-schema`) и отдельный файл результата (`-o/--output-last-message`);
- есть возобновление шагов (`codex exec resume ...`) для multi-stage конвейера.

## 6.2.1 Что именно попадает в контекст `codex exec`

На старте run контекст складывается из нескольких слоев:

1. Встроенные системные/продуктовые инструкции Codex.
2. Instruction chain из `AGENTS.*` (см. ниже отдельный раздел).
3. Твой `PROMPT` аргумент.
4. Если stdin запайпан и `PROMPT` тоже задан — stdin добавляется как дополнительный контекст.
5. Если `PROMPT` равен `-` — весь prompt читается из stdin.
6. Изображения из `-i/--image`.
7. Конфиг и overrides (`~/.codex/config.toml`, `--profile`, `-c key=value`).

Важно:

- Codex не “всасывает весь репозиторий в prompt” заранее; он читает файлы/состояние через tool-use по ходу решения.
- `cwd` и writable roots ограничивают доступный ему мир (`-C`, `--add-dir`, sandbox-политика).

## 6.2.2 `AGENTS.md` в non-interactive: как ищется и применяется

Да, локальные `AGENTS.md` учитываются и в `codex exec`, не только в среде задач BitGN.

Официальный порядок discovery:

1. **Global scope**: в `CODEX_HOME` (по умолчанию `~/.codex`) берется `AGENTS.override.md`, иначе `AGENTS.md`.
2. **Project scope**: от project root (обычно git root) вниз до текущей директории запуска.
3. В каждой директории: сначала `AGENTS.override.md`, потом `AGENTS.md`, потом fallback-имена из `project_doc_fallback_filenames`.
4. В каждой директории берется максимум один файл.

Merge order:

- файлы конкатенируются от root вниз, разделяясь пустыми строками;
- файлы ближе к `cwd` оказываются позже в объединённом промпте и фактически переопределяют более ранние инструкции.

Ограничения и нюансы:

- цепочка строится **на старте run** (для TUI обычно один раз на сессию; для `exec` — на каждый запуск);
- пустые файлы пропускаются;
- поиск останавливается на текущей директории запуска;
- суммарный объём ограничен `project_doc_max_bytes` (по умолчанию **32 KiB**); при достижении лимита оставшиеся файлы не загружаются;
- можно добавить альтернативные имена (`project_doc_fallback_filenames`) и поднять лимит через `project_doc_max_bytes`.

## 6.2.3 Контекст между запусками: persist vs ephemeral

- По умолчанию `exec` сохраняет rollout/session-файлы локально.
- `--ephemeral` отключает сохранение.
- `codex exec resume` продолжает предыдущую non-interactive сессию, восстанавливая её контекст.
- Можно указать конкретный session ID (`codex exec resume <SESSION_ID>`) или взять последнюю сессию (`codex exec resume --last`); флаг `--all` расширяет поиск за пределы текущей `cwd`.

## 6.2.4 Машинно-читаемый вывод и orchestration

Базовые режимы:

- `stdout`: финальный message;
- `stderr`: ход выполнения;
- `--json`: JSONL-события (`thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.started`, `item.completed`, `error`); item types включают agent messages, reasoning, command executions, file changes, MCP tool calls, web searches, plan updates.

Полезные флаги:

- `-o/--output-last-message`: записать финал в файл (и при этом оставить печать в `stdout`);
- `--output-schema`: потребовать финал в JSON Schema-форме;
- `--json`: удобно для парсинга шагов и ошибок в runner-е.

## 6.2.5 Sandbox/approvals в fully-automated pipeline

Из официального non-interactive гайда:

- по умолчанию `codex exec` работает в `read-only` sandbox;
- `--full-auto` включает low-friction пресет: `--sandbox workspace-write` + `--ask-for-approval on-request`;
- `--sandbox workspace-write` — средний уровень: разрешает запись в workspace и `/tmp`;
- `--sandbox danger-full-access` — полный доступ, только в изолированном runner/контейнере;
- `--dangerously-bypass-approvals-and-sandbox` (алиас `--yolo`) — отключает и sandbox, и approvals полностью; при этом `web_search` автоматически переключается на `live`.

Git-репозиторий обязателен:

- `codex exec` требует запуска внутри git-репозитория для защиты от деструктивных изменений;
- если среда заведомо безопасна — можно обойти через `--skip-git-repo-check`.

Практический момент для multi-agent:

- в non-interactive потоке, если нужна новая approval, которую негде спросить у человека, действие падает ошибкой и возвращается в parent workflow.

CI-аутентификация:

- в `codex exec` поддерживается `CODEX_API_KEY` как переменная окружения (рекомендованный способ для CI);
- `CODEX_API_KEY` работает **только** в `codex exec`, не в интерактивном режиме;
- альтернатива: `codex login --with-api-key` (stdin pipe).

Дополнительно:

- если MCP сервер помечен как `required = true` и не поднялся, `codex exec` завершается с ошибкой.

## 6.2.6 Skills в non-interactive

Да, skills доступны в CLI и, соответственно, в `codex exec`.

Как это работает:

- Codex сначала читает только metadata skills (`name`, `description`, path), а полный `SKILL.md` подгружает только при активации skill (progressive disclosure).
- Активация бывает:
  - explicit (упоминание skill),
  - implicit (по совпадению task и `description`).

Где ищутся skills (официально):

- **repo scope**: `.agents/skills` в `$CWD`, затем в каждой родительской директории вверх до `$REPO_ROOT` включительно; Codex следует за симлинками;
- **user scope**: `$HOME/.agents/skills`;
- **admin scope**: `/etc/codex/skills`;
- **system**: встроенные skills от OpenAI (skill-creator и др.).

Если два skill имеют одинаковый `name`, Codex не мержит их — оба доступны в селекторе.

Важно для твоего окружения:

- в этой машине активно используется `~/.codex/config.toml` с `[[skills.config]]` (enable/disable по path), так что конкретные skills можно отключать без удаления файлов.

## 6.2.7 Кастомные subagents в non-interactive

Да, доступны.

База:

- встроенные роли: `default`, `worker`, `explorer`;
- subagent workflow в текущих релизах включен по умолчанию;
- Codex спаунит subagents только когда ты явно это попросил в инструкции.

Кастомные роли:

- personal: `~/.codex/agents/*.toml`,
- project: `.codex/agents/*.toml`.

Минимум в файле роли:

- `name`,
- `description`,
- `developer_instructions`.

Дополнительно можно задавать:

- `model`,
- `model_reasoning_effort`,
- `sandbox_mode`,
- `mcp_servers`,
- `skills.config`,
- `nickname_candidates` — пул display-имён для спаунов одного агента (presentation-only, идентификация по `name`).

Если кастомный агент имеет тот же `name`, что и встроенный (например, `explorer`), кастомный агент приоритетнее.

Batch-обработка (экспериментально):

- `spawn_agents_on_csv` читает CSV, спаунит по одному worker-агенту на строку, собирает результаты в выходной CSV;
- полезно для массового аудита файлов, PR, сервисов;
- каждый worker обязан вызвать `report_agent_job_result` ровно один раз;
- дефолтный таймаут на worker: `1800` секунд (переопределяется через `agents.job_max_runtime_seconds` или per-call `max_runtime_seconds`).

Лимиты fan-out:

- `agents.max_threads` (по умолчанию 6),
- `agents.max_depth` (по умолчанию 1; повышение увеличивает токены и latency),
- `agents.job_max_runtime_seconds`.

## 6.2.8 Rules/Hooks: как усилить deterministic automation

Для production-контура это очень полезно:

- **Rules** (`~/.codex/rules/*.rules` и team config layers) управляют командами вне sandbox через `prefix_rule()` в формате Starlark; три уровня решений: `allow`, `prompt`, `forbidden`; при совпадении нескольких правил выбирается самое строгое. Можно проверять правила до деплоя через `codex execpolicy check`.
- **Hooks** (экспериментально, требуют `[features] codex_hooks = true` в `config.toml`) позволяют в lifecycle добавлять детерминированные скрипты; поддерживаемые события: `SessionStart`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`. Хуки ищутся в `~/.codex/hooks.json` и `<repo>/.codex/hooks.json`; все совпавшие из разных файлов запускаются. Hooks пока отключены на Windows.

Это удобно для:

- policy enforcement (блокировка деструктивных команд до выполнения),
- единообразной telemetry/логики preflight,
- автоматического review/stop-criteria,
- сканирования промптов (например, блокировка утечки API-ключей через `UserPromptSubmit`).

## 6.2.9 Практические шаблоны запуска

Одношаговый автономный вызов:

```bash
codex exec \
  -C /path/to/agent-runner \
  -m gpt-5.4 \
  --json \
  --output-schema ./schemas/next_step.schema.json \
  --output-last-message /tmp/next_step.json \
  "Given instruction + history + tool specs, output exactly one next tool action."
```

Prompt + stdin как дополнительный контекст:

```bash
npm test 2>&1 \
  | codex exec --json "summarize failing tests and propose smallest fix"
```

Staged pipeline с resume:

```bash
codex exec --json "review the change for race conditions"
codex exec resume --last --json "fix the race conditions you found"
```

CI pipeline с API key auth:

```bash
CODEX_API_KEY="$SECRET_KEY" codex exec \
  --full-auto \
  --skip-git-repo-check \
  --json \
  "run the test suite, identify failures, propose minimal fix"
```

Запуск вне git-репозитория:

```bash
codex exec --skip-git-repo-check --ephemeral "triage this directory"
```

## 6.3 Review режим

Есть отдельная команда:

```bash
codex review --uncommitted
```

Это удобный строительный блок для automatic review loop.

## 6.4 Выбор моделей

В Codex CLI модель задается через `-m`.
Также есть локальный OSS-путь (`--oss`, `--local-provider`), если нужен полностью локальный инференс.

## 6.5 Что проверено локально в этом окружении

- `codex --help`: есть оба нужных режима (`interactive` по умолчанию и `exec` для non-interactive).
- `codex review --help`: есть отдельный non-interactive review-командлет.
- `codex features list`: флаг `multi_agent` присутствует и включен (`stable`, `true`).
- `codex -V`: версия CLI в этом окружении — `0.118.0`.
- `codex exec --json --ephemeral ...`: JSONL-формат событий подтвержден, но полный прогон в этой песочнице упирается в сетевое ограничение (`Operation not permitted` на websocket/API).

## 7) Multi-agent / reviewer loop: можно ли и как

Да, можно, если loop полностью автоматический.

Практичный вариант:

1. **Executor pass**: агент делает основной план/действия.
2. **Reviewer pass**: второй проход ищет риски/регрессии (`codex review` или отдельный `codex exec` с ролью reviewer).
3. **Fix pass**: агент применяет только найденные fixes.
4. Лимитируешь количество циклов (обычно 1-2), чтобы не сжечь budget/latency.

Важно: reviewer loop не должен требовать ручного подтверждения человеком внутри run.

## 8) Рекомендованная архитектура под соревнование

Лучше не “заменять” Python runner Codex-ом, а сделать гибрид:

- Python/Go runner управляет `StartRun/StartTrial/EndTrial/SubmitRun`.
- Он же делает dispatch в runtime RPC.
- Codex CLI используется как “brain” для выбора следующего структурированного шага.
- Ответ Codex всегда парсится как strict schema, без free-form интерпретаций.

Плюс такого подхода: детерминированность контура вызовов и простой контроль лимитов.

## 9) Частые ошибки, которые ломают score

- Нет явного terminal `Answer`.
- Агент сделал “правильный текст”, но не сделал требуемый side effect.
- Слишком много лишних/destructive tool calls.
- Игнор `AGENTS.md` и process-доков в runtime-репозитории.
- Интерактивный ручной steering в боевом прогоне.

## 10) Важные наблюдения по текущему состоянию репо (на 10 апреля 2026)

- В локальном snapshot:
  - `bitgn/pac1-dev` -> `harness_id = bitgn/pcm`, `EVAL_POLICY_OPEN`, 43 задачи.
  - `bitgn/sandbox` -> `harness_id = bitgn/mini-harness`, `EVAL_POLICY_OPEN`, 7 задач.
- Основной день соревнования — **11 апреля 2026** (якорь: Vienna time), то есть на момент отчета это еще предсоревновательная фаза.
- В `external/sample-agents/pac1-py` есть расхождение:
  - в `README.md` указаны `BENCHMARK_HOST`/`BENCHMARK_ID`,
  - в `main.py` фактически читаются `BITGN_HOST`/`BENCH_ID`.
  - для реального запуска ориентируйся на `main.py`.

## 11) Практический чеклист “запустить без боли”

1. Проверить env и benchmark id.
2. Зафиксировать schema для `next_step` и terminal action.
3. Ограничить max steps и max tool calls на task.
4. Добавить security outcome ветку (`OUTCOME_DENIED_SECURITY`), не только happy path.
5. Включить auto-review loop (1 проход).
6. Логировать каждый tool call + результат для post-mortem.

## 12) Источники внутри репозитория

- `docs/handbook.md`
- `docs/02_participant_quickstart.md`
- `docs/03_competition_rules_fair_play.md`
- `docs/04_scoring_penalties_leaderboards.md`
- `external/sample-agents/proto/bitgn/harness.proto`
- `external/sample-agents/proto/bitgn/vm/mini.proto`
- `external/sample-agents/proto/bitgn/vm/pcm.proto`
- `external/sample-agents/sandbox-py/main.py`
- `external/sample-agents/sandbox-py/agent.py`
- `external/sample-agents/pac1-py/main.py`
- `external/sample-agents/pac1-py/agent.py`
- `data/bitgn_benchmarks_snapshot.json`
