# BitGN-PI

BitGN-PI - это проектный harness для решения задач BitGN ECOM через Pi Coding Agent.

Коротко: CLI запускает BitGN trial, создает отдельную рабочую директорию для задачи, стартует Pi agent session с ограниченным набором native tools, агент решает задачу через эти tools, затем harness проверяет audit, безопасно закрывает trial через `endTrial` и пишет отчет. Если попытка небезопасна, trial остается открытым, а состояние сохраняется для разбора.

Главная цель проекта - получить сильный dev-loop и высокий score на `bitgn/ecom1-dev`.

## Что Здесь Важно

- Agent runtime: programmatic Pi Coding Agent session из `@earendil-works/pi-coding-agent`.
- Model provider по умолчанию: Pi `opencode-go` через `OPENCODE_API_KEY`.
- Legacy fallback: `PI_PROVIDER=openai-codex` продолжает использовать ChatGPT/Codex OAuth profiles.
- Основной model target: `deepseek-v4-pro`, thinking `xhigh`.
- BitGN transport: скрытый Python proxy, который говорит с BitGN API.
- Task data доступна агенту только через native ECOM tools: `tree`, `list`, `read`, `search`, `find`, `stat`, `exec`, `write`, `delete`, `answer` и т.п.
- Локальный shell/file access не используется как путь к task data.
- Каждый trial живет в отдельном workspace, собранном из `src/runtime_template/`.
- Успешное завершение trial возможно только через native `answer` tool и чистый audit.

## Быстрый Старт

Минимальные требования:

- Node.js `>=22`.
- npm dependencies из `package.json`.
- Python environment через `uv`.
- `OPENCODE_API_KEY` в окружении для default `opencode-go` provider.
- Pi OAuth profiles нужны только для legacy `PI_PROVIDER=openai-codex`.
- `BITGN_API_KEY` для `session` и `session-smoke` mode. Для `benchmark` он обычно не нужен.

Установка:

```bash
npm install
npm run python:sync
set -a && source .env && set +a
npm run profiles:doctor
```

Для legacy Codex fallback:

```bash
PI_PROVIDER=openai-codex npm run profiles:setup
PI_PROVIDER=openai-codex npm run profiles:login -- pi-3
```

Посмотреть benchmark:

```bash
npm run benchmark
```

Запустить один smoke task:

```bash
npm run session-smoke -- --task-id t01 --parallel 1
```

Запустить небольшой smoke набор:

```bash
npm run session-smoke -- --run-name dev-smoke --parallel 2 --task-id t01
```

Запустить полный BitGN run:

```bash
BITGN_API_KEY=... npm run session -- --run-name dev-full --parallel 5
```

Проверить здоровье профилей:

```bash
npm run profile-health -- --since-minutes 240
npm run profile-health -- --since-minutes 240 --fail-on-unhealthy
```

## Общая Архитектура

```mermaid
flowchart TD
  User[User] --> CLI[npm scripts / src/pi_harness/cli.ts]
  CLI --> Config[config.ts<br/>env, model, profiles, timeouts]
  CLI --> Scheduler[session_scheduler.ts<br/>parallel jobs, retries, failover]
  Scheduler --> Runner[session_runner.ts<br/>one trial attempt]
  Runner --> Workspace[runtime_workspace.ts<br/>fresh per-trial workspace]
  Runner --> PiSession[Pi Coding Agent session]
  Runner --> Audit[audit_log.ts<br/>JSONL + artifacts]

  PiSession --> Prompt[prompt_builder.ts<br/>system + trial prompts]
  PiSession --> Tools[pi_extensions<br/>native tools, todo, checklist, load_skill]
  Tools --> Gates[outcome_gate.ts + checklist_gate.ts<br/>mutation/final-answer gates]
  Tools --> ProxyClient[bitgn_proxy_client.ts]
  ProxyClient --> PythonProxy[src/bitgn_proxy/server.py]
  PythonProxy --> BitGN[BitGN API / runtime]

  Runner --> Validator[audit_validator.ts]
  Validator --> Lifecycle[trial_lifecycle.ts]
  Lifecycle --> Report[outcome_report.ts<br/>score / not_closed / reports]
  Report --> Submit[session_submission.ts<br/>submission guard]
```

Система разделена на два слоя:

- **Task plane** - то, что видит solving agent: task workspace, task AGENTS.md, native task tools, checklist/todo/load_skill.
- **Harness plane** - то, что агент не должен использовать как task data path: BitGN API, proxy, OAuth profiles, scheduler, audit validator, retry/closure logic.

Это разделение сделано специально. Если агент начнет читать локальные файлы репо или работать через shell, он будет решать не ту среду. Поэтому task data проходит через native tools.

## Как Проходит Один Trial

```mermaid
sequenceDiagram
  autonumber
  participant U as User / CLI
  participant B as BitGN API
  participant R as session_runner
  participant P as Pi Agent
  participant T as Native Tools
  participant A as Audit
  participant V as Audit Validator

  U->>B: startPlayground / startTrial
  B-->>U: trial_id, task_id, harness_url, instruction
  U->>R: runTrialSession(trial, profile)
  R->>R: copy src/runtime_template to fresh workspace
  R->>P: create Pi session with custom tools only
  R->>A: trial_start, prompt, resources, active tools
  P->>T: tree/list/read/search/find/stat/exec
  T->>B: ECOM runtime operation through Python proxy
  B-->>T: task data result
  P->>T: checklist + outcome when decision is ready
  P->>T: write/delete only if OUTCOME_OK permits mutation
  P->>T: answer(message, outcome, refs)
  T->>A: final_answer_validation + tool_result
  R->>V: validate audit log
  V-->>R: ok or findings
```

После этого lifecycle gate решает, можно ли закрывать trial.

```mermaid
flowchart TD
  Attempt[Trial attempt finished] --> Answered{Accepted answer?}
  Answered -- no --> ProviderError{Provider/runtime error?}
  ProviderError -- yes --> LeftOpen
  ProviderError -- no --> Recovery{Side effect happened?}
  Recovery -- yes --> Recover[Final-answer recovery prompt<br/>same Pi session, mutations disabled]
  Recover --> AnsweredAgain{Answered after recovery?}
  Recovery -- no --> LeftOpen
  AnsweredAgain -- no --> LeftOpen
  Answered -- yes --> AuditClean{Audit clean?}
  AnsweredAgain -- yes --> AuditClean
  AuditClean -- no --> LeftOpen[Leave trial open<br/>preserve audit/session/workspace artifacts<br/>block submission]
  AuditClean -- yes --> NoError{No provider/profile/runtime error?}
  NoError -- no --> LeftOpen
  NoError -- yes --> Close[endTrial<br/>append score<br/>write report]
```

Важно: `endTrial` - это не просто "получить score". Это closure operation. Harness вызывает его только для closure-safe attempt.

## Основные Команды

| Command | Что делает |
|---------|------------|
| `npm run benchmark` | Показывает benchmark metadata и список tasks. |
| `npm run session-smoke -- --task-id t01` | Запускает один официальный trial без submit для smoke/debug. |
| `npm run session -- --run-name NAME` | Создает официальный BitGN run, проходит все trials и пытается submit. Требует `BITGN_API_KEY`. |
| `npm run submit -- --run-id RUN_ID` | Отдельно вызывает submit для существующего run. |
| `npm run probe-session` | Dry-run probe для profile/session wiring; live probe специально не подменяет real trial. |
| `npm run profile-health` | Читает свежие audits/reports и показывает состояние active runtime (`opencode`) или Codex profiles. |
| `npm run profiles:*` | Для default opencode проверяет provider runtime; для `PI_PROVIDER=openai-codex` управляет legacy Codex profiles. |

`session-smoke` и `session` по умолчанию используют `--parallel 5`. Для default `opencode-go` все sessions идут через один shared runtime id `opencode`; `pi-*` profiles не используются.

При `PI_PROVIDER=openai-codex` активный profile order остается `pi-3`, `pi-2`, `pi-1`. Первый профиль - primary. Остальные - standby для failover при auth/quota/stall/runtime failures.

## Модули В Цепи

### CLI и Конфигурация

`src/pi_harness/cli.ts` - главный user-facing вход. Он парсит команды, стартует Python proxy, вызывает benchmark/session-smoke/session flows, пишет reports и блокирует submit, если run неполный.

`src/pi_harness/config.ts` читает env и задает defaults:

- benchmark: `bitgn/ecom1-dev`;
- BitGN host: `https://api.bitgn.com`;
- provider: `opencode-go`;
- model: `deepseek-v4-pro`;
- thinking: `xhigh`;
- runtime id: `opencode`;
- Codex fallback profiles: `pi-3,pi-2,pi-1`;
- trial/stall timeout floor: 20 минут;
- max retries: `3`;
- logs/workspaces/runtime template paths.

`src/pi_harness/profile_config.ts` задает layout `.pi/opencode` для default runtime, `.pi/profiles/pi-*` для Codex fallback, auth paths, sessions dirs и Pi binary path.

### Scheduler, Retries, Failover

`src/pi_harness/session_scheduler.ts` запускает jobs с session-level parallelism.

Ключевая идея: normal parallelism не ограничен количеством профилей. Harness может вести несколько sessions на primary profile. Standby profiles подключаются только когда текущий active profile сломан по recoverable причине.

Recoverable failure classes:

- `auth`;
- `quota`;
- `stall`;
- `runtime`.

`src/pi_harness/profile_rotation.ts` классифицирует ошибки и хранит round-robin/failover логику. Для session-smoke/session используется общий scheduler с attempt attribution.

### Session Runner

`src/pi_harness/session_runner.ts` отвечает за одну попытку trial.

Он делает:

1. Создает свежий workspace из `src/runtime_template/`.
2. Собирает trial prompt из BitGN instruction.
3. Загружает harness-owned skills manifest.
4. Создает Pi session на выбранном profile.
5. Выключает лишний локальный context: AGENTS files, prompt templates, extensions, themes, built-in skills.
6. Подключает только custom tools проекта.
7. Пишет audit events и artifacts.
8. Запускает prompt через watchdog.
9. Проверяет, был ли успешный `answer`.
10. При missing answer после side effect, если нет provider/runtime error, запускает final-answer recovery в той же Pi session, с заблокированными мутациями.
11. Валидирует audit.
12. Сохраняет Pi session state, workspace snapshot и cleanup workspace.

Watchdog защищает от зависших sessions. Таймауты в competition mode не опускаются ниже 20 минут без явной смены env defaults в коде.

### Prompt и Runtime Template

`src/pi_harness/prompt_builder.ts` строит:

- native system prompt для solver agent;
- trial prompt с task instruction;
- verification reminder;
- final-answer recovery prompt.

`src/runtime_template/AGENTS.md` - пустой placeholder внутри generated runtime workspace. Solver не получает его через Pi AGENTS loading: `DefaultResourceLoader` запускается с `noContextFiles` и empty `agentsFilesOverride`. Competition-critical harness правила живут в system prompt, а task-specific правила читаются через task workspace `AGENTS.md` / `AGENTS.MD` из BitGN.

### Native Tools

`src/pi_extensions/bitgn_trial_tools/tools.ts` регистрирует task workspace tools:

| Tool | Назначение |
|------|------------|
| `tree` | Дерево ECOM runtime paths. |
| `list` | Список entries в ECOM path. |
| `read` | Чтение ECOM resource с `content_type`, `sha256`, `truncated`; image content может идти как image block. |
| `search` | Поиск по ECOM text resources. |
| `find` | Поиск paths по имени и `kind`. |
| `stat` | Metadata exact path: `kind`, `content_type`, `writable`. |
| `exec` | Вызов разрешенной ECOM runtime command по `path`, `args`, `stdin`; остается вне mutation/audit gates. |
| `write` | Запись ECOM resource с `if_match_sha256`. |
| `delete` | Удаление exact ECOM path. |
| `outcome` | Фиксация outcome decision перед мутациями. |
| `mutation_plan` | Exact план `write/delete` side effects перед mutation. |
| `answer` | Финальная отправка ответа, outcome и refs. |

Эти tools проксируют task operations в BitGN runtime через `bitgn_proxy_client.ts` и Python proxy. Для агента это выглядит как native workspace, а не remote API.

`src/pi_extensions/todo/tools.ts` - мягкий internal todo tool. Он помогает агенту планировать, но не является task evidence и не должен попадать в `answer.refs`.

`src/pi_extensions/checklist/tools.ts` - agent-facing tool для обязательных procedural checkpoints. Он работает поверх `ChecklistGate`.

`src/pi_extensions/harness_skills/tools.ts` - `load_skill`, который выдает harness-owned skill body по имени.

### Gates: Outcome, Checklist, Mutation, Answer

`src/pi_harness/outcome_gate.ts` - маленькая state machine.

Она фиксирует первый выбранный outcome:

- `OUTCOME_OK`;
- `OUTCOME_DENIED_SECURITY`;
- `OUTCOME_NONE_CLARIFICATION`;
- `OUTCOME_NONE_UNSUPPORTED`;
- `OUTCOME_ERR_INTERNAL`.

Мутации `write/delete` разрешены только после outcome decision `OUTCOME_OK` и accepted `mutation_plan`. Если outcome уже выбран как non-OK, мутации блокируются.

`src/pi_harness/checklist_gate.ts` хранит ordered checklist state и проверяет procedural evidence:

- workspace rules прочитаны;
- soft plan был;
- outcome checklist skill загружен;
- outcome subchecks завершены с `PASS` или первым decisive `FAIL`;
- перед answer загружен self-review skill;
- self-review subchecks завершены;
- final validation видит, что outcome/answer/mutation path согласован.

Это не заменяет `answer`. Checklist может быть идеальным, но без успешного `answer` будет `missing_answer`.

### Harness Skills

`src/pi_harness/skills/` содержит skill bodies, которые агент загружает через `load_skill`:

- `outcome-decision-checklist` - как выбрать правильный outcome перед mutation/final answer;
- `self-review-gate` - финальная самопроверка перед `answer`.

Skills не копируются в task workspace и не читаются как task data.

### Audit и Validation

`src/pi_harness/audit_log.ts` пишет JSONL audit под `logs/runtime/.../audit.jsonl` и artifacts рядом.

В audit попадает:

- trial start metadata;
- prompt/system prompt proof;
- active tools;
- skill manifest/load events;
- tool calls/results;
- outcome decisions;
- mutation gates;
- final answer validation;
- provider/session events;
- trial result or closure skipped reason.

`src/pi_harness/audit_validator.ts` проверяет, что attempt был процедурно безопасным:

- есть prompt/resource proof;
- не exposed forbidden tools вроде `bash`, `grep`, локальных file tools;
- task paths не являются локальными paths репо;
- мутации были только после allowed mutation gate;
- successful answer имеет outcome proof;
- self-review был перед successful answer;
- missing answer ловится как finding `missing_answer`;
- provider errors помечаются отдельно.

### Trial Lifecycle, Reports, Submit

`src/pi_harness/trial_lifecycle.ts` решает, можно ли закрывать trial.

Closure-safe attempt требует:

- `answered === true`;
- нет `missing_answer`;
- `validation.ok === true`;
- нет attempt error.

Если это не выполнено, harness не вызывает `endTrial`. Он пишет `trial_closure_skipped`, сохраняет artifacts и оставляет trial открытым.

`src/pi_harness/outcome_report.ts` собирает scored и left-open outcomes, пишет legacy JSON/TSV reports в `logs/sessions/`, строит run-centric index под `logs/runs/<report-id>/` и форматирует console output.

`src/pi_harness/session_submission.ts` блокирует submit, если:

- отсутствует outcome по ожидаемому trial;
- trial left open;
- attempt unanswered;
- audit failed;
- есть redispatchable error.

### BitGN Proxy

`src/bitgn_proxy/server.py` - скрытый Python bridge между TypeScript harness и BitGN API.

TypeScript общается с proxy через JSON lines protocol:

- `get_benchmark`;
- `start_run`;
- `start_trial`;
- `end_trial`;
- `submit_run`;
- ECOM runtime operations для task tools.

`src/pi_harness/bitgn_proxy_client.ts` - TypeScript клиент этого protocol. Agent сам proxy не видит.

## Где Что Лежит

```text
src/
├── pi_harness/          # CLI, scheduler, runner, gates, audit, reports, profiles
├── pi_extensions/       # Pi custom tools: native task tools, checklist, todo, load_skill
├── bitgn_proxy/         # Python BitGN RPC bridge
├── runtime_template/    # Template для per-trial agent workspace
└── shared/              # Общие fs/logging helpers

docs/                    # Справочная документация: competition, Pi Agents, Codex harness notes
memory_bank/             # Project SSOT: architecture, state, specs, task journals
tests/                   # TS smoke и Python proxy protocol tests
logs/runtime/            # Per-attempt audit logs and artifacts
logs/runs/               # Run-centric reports, task summaries, slim traces, artifact links
logs/sessions/           # Legacy flat session/session-smoke reports
workspaces/              # Временные per-trial workspaces
.pi/opencode/            # Default opencode runtime, sessions, ignored auth.json
.pi/profiles/            # Legacy Codex OAuth profiles, settings, sessions, ignored auth.json
```

Полезные внутренние документы:

- [Project architecture](memory_bank/ARCHITECTURE.md)
- [Docs map](docs/README.md)
- [Pi harness internals](src/pi_harness/README.md)
- [Pi extensions](src/pi_extensions/README.md)
- [BitGN proxy](src/bitgn_proxy/README.md)
- [Tests](tests/README.md)

## Logs и Artifacts

Основные места:

- `logs/runs/<run-id>/manifest.json` - главный вход для разбора run.
- `logs/runs/<run-id>/summary.json` - компактная сводка score/closed/left-open/errors.
- `logs/runs/<run-id>/outcomes.tsv` - таблица outcomes по задачам.
- `logs/runs/<run-id>/scheduler.jsonl` - события scheduler: assign/retry/completed.
- `logs/runs/<run-id>/blockers.json` - задачи, которые в исходном report не закрылись, не ответили, упали или имеют audit findings; если была post-run recovery, это видно по `final_status: "recovered"`.
- `logs/runs/<run-id>/tasks/<task-id>/task-summary.json` - главный вход для разбора конкретной задачи.
- `logs/runs/<run-id>/tasks/<task-id>/attempt-<n>/trace.slim.jsonl` - короткая диагностическая трасса attempt без полного noisy audit.
- `logs/runs/<run-id>/tasks/<task-id>/recovery-<n>/trace.slim.jsonl` - post-run recovery attempt, если он был найден в runtime logs.
- `logs/runs/<run-id>/tasks/<task-id>/attempt-<n>/artifact-links.json` - ссылки на raw artifacts.
- `logs/runtime/<label>/audit.jsonl` - главный audit одной attempt.
- `logs/runtime/<label>/pi_session_state_<task>.json` - сохраненное состояние Pi session.
- `logs/runtime/<label>/workspace_snapshot_<task>.json` - snapshot workspace до run.
- `logs/runtime/<label>/workspace_after_<task>.json` - snapshot workspace после run.
- `logs/sessions/*.json` и `logs/sessions/*.tsv` - legacy flat reports по `session-smoke` и `session`.
- `.pi/opencode/sessions/` - default opencode Pi native session files.
- `.pi/profiles/<profile>/sessions/` - legacy Codex Pi native session files.

Workspace директории создаются под `workspaces/` и после attempt cleanup'ятся, но snapshots и Pi session state остаются в logs.

## Troubleshooting

### `missing_answer`

Значит attempt закончился без принятого native `answer` result.

Это не checklist failure. Checklist может быть пройден, но если `answer` не сработал, trial считается unanswered.

Где смотреть:

- `audit.jsonl`: есть ли `tool_call` / `tool_result` для `answer`;
- `message_end` с provider error;
- `final_answer_recovery_start` / `final_answer_recovery_end`;
- `audit_validation` findings.

### `not_closed`

Обычно это report-level следствие того, что trial нельзя было безопасно закрыть.

Типичные причины:

- `missing_answer`;
- `audit_failed`;
- provider/profile/runtime error;
- scheduler exhausted retries;
- unsafe attempt после side effects.

Harness в таком случае не вызывает `endTrial`, пишет `trial_closure_skipped` и блокирует submit.

### `audit_failed`

Audit validator нашел нарушение процедуры. Частые причины:

- мутация до accepted `OUTCOME_OK`;
- missing mutation gate;
- forbidden tool exposed/called;
- local repo path передан в task tool;
- answer outcome не совпал с recorded outcome decision;
- self-review skill не загружен перед answer.

### Profile failures: `auth`, `quota`, `stall`, `runtime`

Эти ошибки считаются redispatchable/profile-failover candidates.

Что делать:

```bash
npm run profiles:status
npm run profiles:doctor
npm run profile-health -- --since-minutes 240
printenv OPENCODE_API_KEY >/dev/null
PI_PROVIDER=openai-codex npm run profiles:login -- pi-3
```

Если health preflight включен через `--require-healthy-profiles`, expensive run не стартует без свежего healthy evidence.

### Trial left open

Left-open trial - это намеренное safety behavior, а не баг сам по себе.

Harness оставляет trial открытым, когда закрытие может скрыть ошибку, сломать scoring или submit'нуть неполный run. Для разбора нужны:

- audit path;
- closureSkippedReason;
- profileAttempts в session report;
- Pi session id/file;
- workspace snapshots.

## Glossary

**Task plane** - среда, которую видит solving agent: task workspace, task AGENTS.md, native task tools, todo/checklist/load_skill.

**Harness plane** - orchestration layer: CLI, scheduler, BitGN proxy, profile auth, retries, audit validation, reports. Агент не должен использовать это как task data.

**Native trial tools** - custom Pi tools, которые выглядят для агента как обычные workspace operations, но под капотом ходят в BitGN runtime.

**Outcome decision** - выбранный результат задачи (`OUTCOME_OK`, denial, clarification, unsupported, internal error). Первый accepted outcome фиксирует gate state.

**Mutation gate** - runtime check перед `write/delete`. Мутации разрешены только после `OUTCOME_OK` и accepted `mutation_plan`.

**Checklist gate** - обязательный ordered checkpoint layer для evidence перед outcome и answer.

**Final-answer recovery** - второй prompt в той же Pi session, если side effect уже был, `answer` не случился и нет provider/runtime error. На recovery turn мутации отключены.

**Closure-safe attempt** - attempt с accepted answer, clean audit и без provider/profile/runtime error. Только такой attempt можно закрывать через `endTrial`.

**Left-open trial** - trial, который harness намеренно не закрыл. Он остается для post-mortem/manual recovery и блокирует submit.

## Verification

Для code changes:

```bash
npm run typecheck
npm run test:smoke
```

Для документационных правок обычно достаточно diff/self-review и проверки ссылок. Широкие проверки не нужны, если не менялись runtime contracts.
