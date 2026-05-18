# Codex CLI: non-interactive mode (`codex exec`) -- полный manual
**Актуально на:** 10 апреля 2026
**Источники:** официальная документация OpenAI Codex CLI (developers.openai.com/codex)

---

## 1. Назначение

`codex exec` (алиас `codex e`) -- non-interactive режим Codex CLI.
Codex выполняет задачу автономно, без TUI и без участия человека.

Основные сценарии:

- CI/CD pipeline (pre-merge checks, autofix, release notes);
- скриптовые цепочки, где вывод Codex подаётся в другие инструменты;
- agent-оркестраторы, использующие Codex как "мозг" для выбора следующего шага;
- batch-обработка задач через subagents.

---

## 2. Модель ввода/вывода

```
stdin (optional)  -->  [codex exec]  -->  stdout: финальное сообщение
                                     -->  stderr: прогресс выполнения
```

- По умолчанию `stdout` содержит только финальный ответ агента (plain text).
- Ход выполнения стримится в `stderr`.
- Добавление `--json` превращает `stdout` в JSONL-поток событий.

---

## 3. Базовый запуск

```bash
codex exec "summarize the repository structure and list the top 5 risky areas"
```

Результат можно перенаправить:

```bash
codex exec "generate release notes for the last 10 commits" | tee release-notes.md
```

---

## 4. Контекст: что попадает в промпт

На старте run контекст складывается из нескольких слоёв (в порядке сборки):

1. Встроенные системные инструкции Codex.
2. Instruction chain из `AGENTS.md` (см. раздел 5).
3. Аргумент `PROMPT`.
4. Если stdin запайплен и `PROMPT` тоже задан -- stdin добавляется как дополнительный контекст.
5. Если `PROMPT` равен `-` -- весь промпт читается из stdin.
6. Изображения из `-i / --image`.
7. Config и overrides (`~/.codex/config.toml`, `--profile`, `-c key=value`).

Codex **не** загружает весь репозиторий в промпт заранее. Файлы и состояние читаются через tool-use по ходу решения. Границы доступного мира определяются `cwd`, `--add-dir` и sandbox-политикой.

---

## 5. AGENTS.md: discovery и merge

Локальные `AGENTS.md` учитываются и в `codex exec`.

### 5.1 Порядок discovery

1. **Global scope:** в `CODEX_HOME` (по умолчанию `~/.codex`) берётся `AGENTS.override.md`, иначе `AGENTS.md`. Используется максимум один файл.
2. **Project scope:** от project root (обычно git root) вниз до текущей директории запуска. В каждой директории: сначала `AGENTS.override.md`, потом `AGENTS.md`, потом fallback-имена из `project_doc_fallback_filenames`. Максимум один файл на директорию.

### 5.2 Merge order

- Файлы конкатенируются от root вниз, разделяясь пустыми строками.
- Файлы ближе к `cwd` оказываются позже в объединённом промпте и фактически переопределяют более ранние инструкции.

### 5.3 Ограничения

- Цепочка строится **на старте run** (для `exec` -- на каждый запуск).
- Пустые файлы пропускаются.
- Поиск останавливается на текущей директории запуска.
- Суммарный объём ограничен `project_doc_max_bytes` (по умолчанию **32 KiB**); при достижении лимита оставшиеся файлы не загружаются.

### 5.4 Настройка

```toml
# ~/.codex/config.toml
project_doc_fallback_filenames = ["TEAM_GUIDE.md", ".agents.md"]
project_doc_max_bytes = 65536
```

Переменная `CODEX_HOME` позволяет указать альтернативный профиль:

```bash
CODEX_HOME=$(pwd)/.codex codex exec "List active instruction sources"
```

---

## 6. Stdin piping

### 6.1 Prompt + stdin (инструкция от тебя, данные из pipe)

```bash
npm test 2>&1 \
  | codex exec "summarize the failing tests and propose the smallest likely fix" \
  | tee test-summary.md
```

```bash
curl -s https://api.example.com/health 2>&1 \
  | codex exec "explain the failure and suggest the most likely fix" \
  > debug.md
```

```bash
gh run view 123456 --log \
  | codex exec "write a concise Slack-ready update on the CI failure" \
  | pbcopy
```

### 6.2 Stdin как весь промпт (`codex exec -`)

Когда другой скрипт генерирует промпт целиком:

```bash
cat prompt.txt | codex exec -
```

```bash
printf "Summarize this error log in 3 bullets:\n\n%s\n" "$(tail -n 200 app.log)" \
  | codex exec -
```

```bash
generate_prompt.sh | codex exec - --json > result.jsonl
```

---

## 7. Машинно-читаемый вывод (`--json`)

```bash
codex exec --json "summarize the repo structure" | jq
```

`--json` превращает `stdout` в JSONL-поток. Каждая строка -- отдельный JSON-объект.

### 7.1 Типы событий

| Событие | Описание |
|---|---|
| `thread.started` | Начало потока, содержит `thread_id` |
| `turn.started` | Начало хода агента |
| `turn.completed` | Ход завершён, содержит `usage` (input/output tokens) |
| `turn.failed` | Ход завершился ошибкой |
| `item.started` | Начало элемента (команда, сообщение и т.д.) |
| `item.completed` | Элемент завершён |
| `error` | Ошибка уровня сессии |

### 7.2 Типы item

- agent messages
- reasoning
- command executions
- file changes
- MCP tool calls
- web searches
- plan updates

### 7.3 Пример потока

```jsonl
{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}
{"type":"turn.started"}
{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"in_progress"}}
{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Repo contains docs, sdk, and examples directories."}}
{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122}}
```

---

## 8. Structured output (`--output-schema`)

Если downstream-шаг требует строгую JSON-структуру:

```bash
codex exec "Extract project metadata" \
  --output-schema ./schema.json \
  -o ./project-metadata.json
```

Где `schema.json`:

```json
{
  "type": "object",
  "properties": {
    "project_name": { "type": "string" },
    "programming_languages": {
      "type": "array",
      "items": { "type": "string" }
    }
  },
  "required": ["project_name", "programming_languages"],
  "additionalProperties": false
}
```

Codex валидирует финальный ответ против схемы.

---

## 9. Вывод в файл (`-o` / `--output-last-message`)

```bash
codex exec -o /tmp/result.txt "analyze the codebase"
```

- Финальное сообщение агента записывается в указанный файл.
- При этом оно **также** печатается в `stdout`.
- Удобно комбинировать с `--json` в CI: JSONL-поток идёт в stdout для парсинга, а финальный ответ дублируется в файл.

---

## 10. Сессии: persist, ephemeral, resume

### 10.1 Персистентность

По умолчанию `codex exec` сохраняет rollout/session-файлы на диск.

```bash
codex exec --ephemeral "triage this repo"
```

`--ephemeral` отключает сохранение (полезно для одноразовых запусков в CI).

### 10.2 Resume

Продолжение предыдущей non-interactive сессии:

```bash
# Двухстадийный pipeline
codex exec --json "review the change for race conditions"
codex exec resume --last --json "fix the race conditions you found"
```

Варианты:

| Команда | Описание |
|---|---|
| `codex exec resume <SESSION_ID>` | Продолжить конкретную сессию по ID |
| `codex exec resume --last` | Продолжить последнюю сессию из текущей `cwd` |
| `codex exec resume --last --all` | Продолжить последнюю сессию из любой директории |

При resume можно передать follow-up промпт и прикрепить изображения (`-i`).

---

## 11. Sandbox и approvals

### 11.1 Уровни sandbox

| Флаг | Доступ | Когда использовать |
|---|---|---|
| (по умолчанию) | `read-only` | Анализ, ревью, генерация текста |
| `--sandbox workspace-write` | Запись в workspace и `/tmp` | Автоматические правки кода |
| `--full-auto` | `workspace-write` + `on-request` approvals | Low-friction локальная автоматизация |
| `--sandbox danger-full-access` | Полный доступ к FS | Только в изолированном runner/контейнере |
| `--yolo` | Без sandbox и без approvals | Только в полностью изолированной среде |

`--full-auto` -- это шорткат для `--sandbox workspace-write --ask-for-approval on-request`.

`--yolo` (полное имя `--dangerously-bypass-approvals-and-sandbox`) дополнительно переключает `web_search` на `live`.

### 11.2 Approvals в non-interactive

В non-interactive потоке, если действие требует approval, которую негде спросить у человека, оно **падает ошибкой** и возвращается в parent workflow.

Subagents наследуют sandbox-политику родителя, включая runtime overrides (`--yolo`, `/approvals` и т.д.).

### 11.3 Дополнительные ограничения доступа

```bash
# Добавить директорию с write-доступом помимо workspace
codex exec --add-dir /path/to/extra "update configs in both directories"
```

`--add-dir` предпочтительнее, чем `danger-full-access`, если нужен доступ к ограниченному числу внешних директорий.

---

## 12. Git-репозиторий

`codex exec` требует запуска внутри git-репозитория. Это защита от деструктивных изменений (Codex может откатить через git).

```bash
# Обойти проверку, если среда заведомо безопасна
codex exec --skip-git-repo-check "triage this directory"
```

---

## 13. Аутентификация

### 13.1 API key (рекомендуется для CI)

```bash
CODEX_API_KEY="$SECRET" codex exec --json "triage open bug reports"
```

`CODEX_API_KEY` поддерживается **только** в `codex exec`, не в интерактивном режиме.

### 13.2 Login через stdin

```bash
printenv OPENAI_API_KEY | codex login --with-api-key
```

### 13.3 ChatGPT-managed auth в CI (advanced)

Для enterprise-команд, использующих Codex через ChatGPT-аккаунт на доверенных runner-ах:

- Файл `~/.codex/auth.json` содержит access tokens -- обращаться как с паролем.
- Не коммитить, не расшаривать.
- Не использовать для public/open-source репозиториев.
- При невозможности `codex login` на runner -- seed через secure storage, запустить Codex для refresh, персистировать обновлённый файл между запусками.

### 13.4 Проверка статуса

```bash
codex login status  # exit 0 = аутентификация есть
```

---

## 14. MCP-серверы

MCP-серверы, настроенные в `config.toml`, доступны в `codex exec`.

Критически важно для automation:

- Если MCP сервер помечен как `required = true` и не поднялся, `codex exec` завершается с ошибкой (а не продолжает без сервера).

---

## 15. Skills

Skills доступны в `codex exec` с тем же поведением, что и в интерактивном режиме.

### 15.1 Progressive disclosure

Codex загружает только metadata skills (`name`, `description`, path) при старте. Полный `SKILL.md` подгружается при активации.

### 15.2 Активация

- **Explicit:** упоминание skill в промпте (CLI: `/skills` или `$skill-name`).
- **Implicit:** Codex сам выбирает skill, когда задача совпадает с `description`.

Implicit matching можно отключить для конкретного skill через `agents/openai.yaml`:

```yaml
policy:
  allow_implicit_invocation: false
```

### 15.3 Где ищутся skills

| Scope | Путь | Назначение |
|---|---|---|
| REPO | `.agents/skills` в `$CWD` и вверх до `$REPO_ROOT` | Проектные и модульные skills |
| USER | `$HOME/.agents/skills` | Персональные skills пользователя |
| ADMIN | `/etc/codex/skills` | Общемашинные/контейнерные skills |
| SYSTEM | Встроенные в Codex | skill-creator, plan и др. |

Codex следует за симлинками. Если два skill имеют одинаковый `name`, оба доступны (без мержа).

### 15.4 Enable/disable через config

```toml
# ~/.codex/config.toml
[[skills.config]]
path = "/path/to/skill/SKILL.md"
enabled = false
```

---

## 16. Subagents и кастомные агенты

### 16.1 Встроенные роли

| Роль | Назначение |
|---|---|
| `default` | General-purpose fallback |
| `worker` | Execution-focused (имплементация, фиксы) |
| `explorer` | Read-heavy codebase exploration |

Subagent workflow включен по умолчанию (`multi_agent = true`). Codex спаунит subagents только при явном запросе в инструкции.

### 16.2 Кастомные роли

Размещение:

- Personal: `~/.codex/agents/*.toml`
- Project: `.codex/agents/*.toml`

Обязательные поля:

| Поле | Тип | Описание |
|---|---|---|
| `name` | string | Идентификатор агента (source of truth, не имя файла) |
| `description` | string | Когда использовать этого агента |
| `developer_instructions` | string | Основные инструкции для агента |

Опциональные поля: `nickname_candidates`, `model`, `model_reasoning_effort`, `sandbox_mode`, `mcp_servers`, `skills.config`.

Пример `.codex/agents/reviewer.toml`:

```toml
name = "reviewer"
description = "PR reviewer focused on correctness, security, and missing tests."
developer_instructions = """
Review code like an owner.
Prioritize correctness, security, behavior regressions, and missing test coverage.
"""
nickname_candidates = ["Atlas", "Delta", "Echo"]
model = "gpt-5.4"
model_reasoning_effort = "high"
sandbox_mode = "read-only"
```

Если кастомный агент имеет тот же `name`, что и встроенный, кастомный приоритетнее.

### 16.3 Лимиты fan-out

| Параметр | Default | Описание |
|---|---|---|
| `agents.max_threads` | 6 | Максимум одновременно открытых agent threads |
| `agents.max_depth` | 1 | Глубина вложенности (root = 0); повышение увеличивает токены и latency |
| `agents.job_max_runtime_seconds` | -- | Таймаут на worker (для CSV jobs default 1800s) |

### 16.4 Batch-обработка через CSV (экспериментально)

`spawn_agents_on_csv` читает CSV, спаунит по одному worker-агенту на строку, собирает результаты.

```text
Create /tmp/components.csv with columns path,owner and one row per frontend component.

Then call spawn_agents_on_csv with:
- csv_path: /tmp/components.csv
- id_column: path
- instruction: "Review {path} owned by {owner}. Return JSON with keys path, risk, summary, and follow_up via report_agent_job_result."
- output_csv_path: /tmp/components-review.csv
- output_schema: an object with required string fields path, risk, summary, and follow_up
```

Каждый worker обязан вызвать `report_agent_job_result` ровно один раз. Прогресс -- single-line update в `stderr`.

---

## 17. Rules

Rules (экспериментально) управляют командами, выполняемыми вне sandbox.

Формат файлов: `.rules` в Starlark-синтаксисе (Python-подобный, без побочных эффектов).

Расположение: `~/.codex/rules/` и team config layers.

### 17.1 Пример правила

```python
# ~/.codex/rules/default.rules
prefix_rule(
    pattern = ["rm", "-rf"],
    decision = "forbidden",
    justification = "Destructive command blocked globally",
    match = ["rm -rf /tmp/test"],
    not_match = ["rm file.txt"],
)
```

### 17.2 Уровни решений

| Decision | Описание |
|---|---|
| `allow` | Выполнить без промпта |
| `prompt` | Запросить подтверждение (в non-interactive -- ошибка) |
| `forbidden` | Заблокировать |

При совпадении нескольких правил выбирается самое строгое (`forbidden` > `prompt` > `allow`).

### 17.3 Тестирование правил

```bash
codex execpolicy check --pretty \
  --rules ~/.codex/rules/default.rules \
  -- gh pr view 7888 --json title,body,comments
```

### 17.4 Shell wrappers

Для `bash -lc "cmd1 && cmd2"` Codex пытается разделить скрипт на отдельные команды (через tree-sitter) и применяет правила к каждой. Если скрипт использует переменные, редиректы, подстановки -- применяется к invocation целиком.

---

## 18. Hooks

Hooks (экспериментально) позволяют встраивать детерминированные скрипты в lifecycle Codex.

**Требуется включение:**

```toml
# ~/.codex/config.toml
[features]
codex_hooks = true
```

Расположение: `~/.codex/hooks.json` и `<repo>/.codex/hooks.json`. Все совпавшие хуки из всех файлов запускаются конкурентно.

### 18.1 Поддерживаемые события

| Событие | Matcher фильтрует | Scope | Описание |
|---|---|---|---|
| `SessionStart` | source (`startup` / `resume`) | Session | Инициализация, загрузка контекста |
| `PreToolUse` | tool name (пока только `Bash`) | Turn | До выполнения команды; может заблокировать |
| `PostToolUse` | tool name (пока только `Bash`) | Turn | После выполнения; может добавить контекст |
| `UserPromptSubmit` | -- (matcher игнорируется) | Turn | Перед отправкой промпта; может заблокировать |
| `Stop` | -- (matcher игнорируется) | Turn | При завершении хода; может продолжить |

### 18.2 Пример hooks.json

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup",
        "hooks": [
          {
            "type": "command",
            "command": "python3 ~/.codex/hooks/session_start.py",
            "statusMessage": "Loading session notes",
            "timeout": 30
          }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "python3 .codex/hooks/pre_tool_policy.py",
            "statusMessage": "Checking Bash command"
          }
        ]
      }
    ]
  }
}
```

### 18.3 Входные данные

Каждый hook получает JSON-объект на `stdin` с общими полями:

| Поле | Тип | Описание |
|---|---|---|
| `session_id` | string | ID текущей сессии |
| `cwd` | string | Рабочая директория |
| `hook_event_name` | string | Имя события |
| `model` | string | Активная модель |
| `transcript_path` | string / null | Путь к файлу транскрипта |

Turn-scoped хуки (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`) также содержат `turn_id`.

### 18.4 Выходные данные

Exit 0 без вывода -- успех, Codex продолжает.

JSON на stdout может включать:

```json
{
  "continue": true,
  "stopReason": "optional",
  "systemMessage": "optional developer context"
}
```

Для `PreToolUse` -- блокировка команды:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "Destructive command blocked by hook."
  }
}
```

Альтернативно: exit code `2` + reason в `stderr`.

### 18.5 Ограничения

- Hooks отключены на Windows.
- `PreToolUse` и `PostToolUse` перехватывают только `Bash` (не MCP, Write, WebSearch).
- Агент может обходить `PreToolUse`, записав скрипт на диск и запустив его -- это guardrail, не полная enforcement boundary.
- `timeout` по умолчанию 600 секунд.

---

## 19. Полная таблица флагов `codex exec`

| Флаг | Тип | Default | Описание |
|---|---|---|---|
| `PROMPT` | string / `-` | -- | Инструкция. `-` -- читать из stdin |
| `-i, --image` | path[,path...] | -- | Прикрепить изображения |
| `-m, --model` | string | из config | Модель для этого запуска |
| `--oss` | boolean | false | Локальный OSS-провайдер (требует Ollama) |
| `-s, --sandbox` | read-only / workspace-write / danger-full-access | read-only | Sandbox-политика |
| `--full-auto` | boolean | false | `workspace-write` + `on-request` approvals |
| `--yolo` | boolean | false | Без sandbox и approvals |
| `-C, --cd` | path | cwd | Рабочая директория |
| `--add-dir` | path | -- | Дополнительные writable директории (repeatable) |
| `--skip-git-repo-check` | boolean | false | Разрешить запуск вне git repo |
| `--ephemeral` | boolean | false | Не сохранять сессию на диск |
| `--json` | boolean | false | JSONL-события в stdout |
| `-o, --output-last-message` | path | -- | Записать финальное сообщение в файл |
| `--output-schema` | path | -- | JSON Schema для финального ответа |
| `--color` | always / never / auto | auto | ANSI-цвета в stdout |
| `-p, --profile` | string | -- | Профиль из config.toml |
| `-c, --config` | key=value | -- | Inline config override (repeatable) |
| `--search` | boolean | false | Включить live web search |
| `--enable` | feature | -- | Включить feature flag (repeatable) |
| `--disable` | feature | -- | Выключить feature flag (repeatable) |

### Resume subcommand

| Форма | Описание |
|---|---|
| `codex exec resume <SESSION_ID>` | Продолжить конкретную сессию |
| `codex exec resume --last` | Последняя сессия из текущей cwd |
| `codex exec resume --last --all` | Последняя сессия из любой директории |

---

## 20. Практические рецепты

### 20.1 Одношаговый автономный вызов со strict schema

```bash
codex exec \
  -C /path/to/agent-runner \
  -m gpt-5.4 \
  --json \
  --output-schema ./schemas/next_step.schema.json \
  --output-last-message /tmp/next_step.json \
  "Given instruction + history + tool specs, output exactly one next tool action."
```

### 20.2 Двухстадийный pipeline

```bash
codex exec --json "review the change for race conditions"
codex exec resume --last --json "fix the race conditions you found"
```

### 20.3 CI autofix с API key

```bash
CODEX_API_KEY="$SECRET_KEY" codex exec \
  --full-auto \
  --skip-git-repo-check \
  --json \
  "run the test suite, identify failures, propose minimal fix"
```

### 20.4 Pipe CI logs в Codex

```bash
gh run view 123456 --log \
  | codex exec "summarize the failure in 5 bullets for the pull request thread" \
  | gh pr comment 789 --body-file -
```

### 20.5 Batch-ревью через subagents

```bash
codex exec --full-auto "$(cat <<'EOF'
Review the current PR (this branch vs main).
Spawn one agent per point, wait for all, summarize:
1. Security issues
2. Code quality
3. Bugs
4. Race conditions
5. Test flakiness
6. Maintainability
EOF
)"
```

### 20.6 Одноразовый запуск вне git

```bash
codex exec --skip-git-repo-check --ephemeral "triage this directory"
```

### 20.7 GitHub Actions: autofix on CI failure

```yaml
name: Codex auto-fix on CI failure

on:
  workflow_run:
    workflows: ["CI"]
    types: [completed]

permissions:
  contents: write
  pull-requests: write

jobs:
  auto-fix:
    if: ${{ github.event.workflow_run.conclusion == 'failure' }}
    runs-on: ubuntu-latest
    env:
      OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.workflow_run.head_sha }}
          fetch-depth: 0

      - name: Install Codex
        run: npm i -g @openai/codex

      - name: Authenticate Codex
        run: codex login --api-key "$OPENAI_API_KEY"

      - name: Run Codex
        run: |
          codex exec --full-auto --sandbox workspace-write \
            "Read the repository, run the test suite, identify the minimal change needed to make all tests pass, implement only that change, and stop."

      - name: Verify tests
        run: npm test --silent

      - name: Create pull request
        if: success()
        uses: peter-evans/create-pull-request@v6
        with:
          branch: codex/auto-fix-${{ github.event.workflow_run.run_id }}
          title: "Auto-fix failing CI via Codex"
```

---

## 21. Конфигурация: ключевые параметры для exec

Все параметры из `~/.codex/config.toml` действуют и в `codex exec`.

```toml
# ~/.codex/config.toml

model = "gpt-5.4"
model_reasoning_effort = "high"
approval_policy = "never"          # для non-interactive: "never" или "on-request"
sandbox_mode = "workspace-write"
web_search = "cached"              # "cached" | "live" | "disabled"

[features]
multi_agent = true
codex_hooks = true
shell_snapshot = true

[agents]
max_threads = 6
max_depth = 1

[shell_environment_policy]
include_only = ["PATH", "HOME", "CODEX_API_KEY"]
```

### Precedence (от высшего к низшему)

1. CLI флаги и `-c` overrides
2. `--profile` значения
3. Project config: `.codex/config.toml` (от root к cwd, ближайший побеждает)
4. User config: `~/.codex/config.toml`
5. System config: `/etc/codex/config.toml`
6. Built-in defaults

---

## 22. Feature flags (релевантные для exec)

| Ключ | Default | Maturity | Описание |
|---|---|---|---|
| `multi_agent` | true | Stable | Subagent collaboration |
| `codex_hooks` | false | Under development | Lifecycle hooks |
| `shell_snapshot` | true | Stable | Ускорение повторных команд |
| `shell_tool` | true | Stable | Default shell tool |
| `smart_approvals` | false | Experimental | Guardian reviewer subagent для approvals |
| `unified_exec` | true | Stable | Unified PTY-backed exec tool |
| `undo` | false | Stable | Per-turn git ghost snapshots |
| `fast_mode` | true | Stable | Fast mode / `service_tier = "fast"` |

---

## 23. Troubleshooting

| Симптом | Причина | Решение |
|---|---|---|
| `fatal: not a git repository` | Запуск вне git repo | `--skip-git-repo-check` |
| MCP server error on startup | `required = true` MCP не поднялся | Проверить MCP-конфиг, убрать `required` или починить сервер |
| Action fails with approval error | Non-interactive не может запросить approval | Повысить sandbox (`--full-auto`, `--yolo`) или добавить rule с `allow` |
| Instructions not loaded | Пустой AGENTS.md или вне project root | Проверить содержимое файла, запустить из правильной директории |
| Instructions truncated | Суммарный объём > `project_doc_max_bytes` | Увеличить лимит или разбить файлы |
| Session resume fails | Сессия была `--ephemeral` | Без `--ephemeral` для pipeline с resume |
| Stale instructions | Кэш отсутствует, но стартовали из другой директории | Проверить `cwd`, Codex пересобирает цепочку на каждый `exec` запуск |

---