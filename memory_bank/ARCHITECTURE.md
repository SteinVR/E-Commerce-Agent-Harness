# Project Architecture: BitGN-PI

> This document is Architecture of the project: the single source of truth for the project's logic, design, and behavior.

---

## 0. User Intent

```text
# About
Этот проект развивает идеи агентного harness-а для решения задач BitGN ECOM на базе персонализированного PI Agents Harness.

# Task Statement
Разработать работающую систему - harness на основе PI Agents, для решения задач BitGN ECOM.
Система должна поддерживать Skills, internal todo, python environment, а так же быть максимально нативной для решения задач соревнования.

# Request
Что должно быть:
- SystemPrompt наследующий содержание AGENTS.md
- Инструмент TODO для агента максимально подобный тому, что есть в Codex CLI Harness.
- Skills
- Отдельная среда - директория для работы агента, обновляемая каждую новую задачу. 
- Default авторизация через `OPENCODE_API_KEY` для `opencode-go`; legacy ChatGPT OAuth и механизм нескольких `pi-*` профилей остаются для `PI_PROVIDER=openai-codex`.
- Retry система, на случай missing answer или других ошибок, с сохранением состояния агента и логов для последующего анализа.
- Страховка от провала из-за проблем с профилем, квотой, runtime, сервером, стагом и другими recoverable ошибками: default `opencode-go` путь сохраняет состояние и не использует профильный fan-out; legacy Codex путь может переключаться на другой профиль и продолжать работу, не теряя прогресс по задаче.
- Триалы / задачи не должны закрываться до тех пор, пока явно не будет вызван answer агентом. Если что-то случилось в ходе, агент не закончил или не вызвал answer -> продолжение решение задачи с продолжением состояния агента. 

# Уточнения
- В данном проекте PI harness оптимизируется под среду соревнования, с целью достижения максимального удобства работы со средой соревнования для агента. Философия - сделать так, чтобы агент максимально нативно жил в среде соревнования и не знал о внешней ее природе.
- Элементы PI Harness должны быть максимально схожи с подобными элементами из Codex CLI Harness. Изначальный Codex-модельный путь остается fallback, а Codex-like поведение сохраняет совместимость поведения при текущем `opencode-go` default.
- Должна быть защита от преждевременного закрытия задачи, триала.
    - Если что-то падает: профиль, квота, ошибка со стороны сервера - не важно, задача не должна закрываться / самбититься. По хорошему, должно сохраняться и состояние агента. Должен быть соответствующий защитный механизм.
- Должна быть поддержка параллельных задач, с несколькими сессиями на один runtime/profile
    - Для default `opencode-go` профили не используются, сессии идут через общий runtime `opencode`.
    - Для legacy Codex fallback должна быть fallback логика для профилей, если один профиль упал - должен включаться защитный профиль/профили.
```

---

## 1. Project Idea & Philosophy

BitGN ECOM is a commerce-style benchmark environment with task-driven trials and scoring.

This project is a PI Agents-based harness for solving BitGN ECOM tasks on `bitgn/ecom1-dev`.

Primary success target: strong closure-safe score on `bitgn/ecom1-dev`.

### Philosophy

BitGN-PI optimizes the Pi harness for the competition environment. The goal is maximum practical convenience for the agent when working inside that environment.

- Make the agent live as natively as possible in the competition environment.
- Keep harness mechanics outside the agent's task environment.
- Prefer a working dev-benchmark loop over premature production optimization.

#### Decisions

- Separate the task plane from the harness plane.
- Hide harness mechanics from the task environment.
- Keep skills harness-owned, not task data.
- Load skills lazily from a compact manifest.
- Do not preload unrelated domain skills.
- Route each harness mode through its own prompt, skill, and tool bundle; do not merge `standard`, `strict`, and `codeact-preview` into one always-on surface.
- Use the Native SystemPrompt as the main behavioral guide.
- Make accepted `answer` the hard completion contract.
- Keep completion validation simple: missing accepted `answer` is the blocking audit failure.
- Keep `todo` as a soft Codex-like planning tool, independent from task evidence, mutation permission, and answer validity.

#### Native Environment

- The agent-facing model is a task workspace.
- Do not expose BitGN transport, proxy, or remote/local mechanics to the solver.
- Put competition-critical harness instructions in the Pi Harness system prompt, not the runtime AGENTS.md.
- Keep trial AGENTS.md authoritative for task-specific environment rules.
- Make the Pi Harness system prompt competition-specific, not generic Pi coding-assistant text.
- Present tools compactly by plane: task workspace tools, harness tools, and skills.
- Keep `standard` and `strict` on task workspace mutation tools; let `codeact-preview` switch to proposal/commit flow while the shared policy controller still enforces the mutation gates.

#### Parallelism

- Concurrency is session-based, not profile-based.
- Default `opencode-go` concurrency uses one shared runtime id `opencode` under `.pi/opencode`.
- In legacy Codex mode, one healthy primary profile may run many concurrent task sessions.
- Default concurrency is `5` sessions and must be configurable via a CLI flag.
- Standby profiles stay queued for normal work and take over on recoverable Codex profile/infrastructure failures, including auth, quota, runtime/server, and stall failures.
- Profile count must not cap normal session parallelism.

#### Trial Lifecycle Safety

- `endTrial` is a scoring/closure operation and must only run after a closure-safe attempt: accepted `answer`, answer-only audit success, and no provider/profile/runtime error.
- Missing accepted `answer` should first trigger same-agent final-answer recovery, asking the current agent to submit `answer`.
- If a profile, quota, auth, server/runtime, stall, provider, or unknown attempt error occurs, the trial must be left open and the run must not be submitted.
- Failed or unsafe attempts must preserve enough state for post-mortem or manual recovery: audit path, workspace snapshots, Pi session ID/file path, and a persisted Pi session-state artifact.
- Session and session-smoke reports must retain unsafe final attempts as left-open outcomes with closure reason, scheduler attempt attribution, audit path, Pi session ID, and Pi session file path; reporting must not silently drop an unclosed trial.
- Retries/failover are allowed after failed recovery or provider/profile/runtime failure; missing answer itself should not immediately abandon the current agent state.
- `submitRun` must not be forced by default. Submission is allowed only after every expected trial has a closure-safe scored outcome and answer-only audit success.
- Harness timeouts must not be shorter than 20 minutes per trial. Any stall watchdog default or configured floor must be at least that baseline unless the user explicitly approves a lower competition-mode timeout.

---

## 2. Project Body

- **Type:** Automated benchmark harness plus Pi custom tool layer.
- **Primary interface:** CLI commands for `benchmark`, `session`, `session-smoke`, and `submit`.
- **Agent runtime:** Programmatic Pi Coding Agent session, not Codex CLI.
- **Default model provider:** Pi `opencode-go` provider through `OPENCODE_API_KEY`.
- **Legacy model provider:** Pi `openai-codex` through ChatGPT OAuth remains available via `PI_PROVIDER=openai-codex`.
- **Initial benchmark:** `bitgn/ecom1-dev`.
- **Initial model target:** `deepseek-v4-pro` with `xhigh` thinking.

---

## 3. User Workflow

1. User loads `.env` with `OPENCODE_API_KEY`; for legacy Codex fallback, user logs into one or more Pi ChatGPT/Codex profiles.
2. User runs a single `session-smoke` task to smoke-test the harness.
3. Harness starts a BitGN trial through the BitGN Harness API.
4. Harness creates a fresh task workspace from the runtime template.
5. Harness starts a Pi agent session with:
   - competition-specific Pi Harness system prompt,
   - compact task workspace tool surface,
   - harness-owned skills,
   - support tools such as Codex-like internal todo and lazy skill loading,
   - no local shell/file tools for task data.
6. Agent solves the task using native trial tools and must finish through the native `answer` tool.
7. Harness ends the trial only after a closure-safe attempt; otherwise it leaves the trial open, preserves agent state, writes logs, and blocks submission.
8. Session orchestration runs configured parallel sessions through the active runtime; in legacy Codex mode it uses the primary healthy profile and standby profiles for recoverable profile/infrastructure failover. The `HarnessMode` router reattaches the mode-specific prompt, skills, and tool plane at session start.
9. User runs full `bitgn/ecom1-dev` sessions, studies failed tasks, and updates prompt/skills/tooling.

---

## 4. Technology Decisions

- **Pi layer:** TypeScript on Node.js, using `@earendil-works/pi-coding-agent`.
- **BitGN RPC layer:** Python 3.11+ initially, using the existing Buf-generated BitGN Python packages.
- **Package managers:** npm for Pi/TypeScript, `uv` for Python.
- **Auth:** Pi `AuthStorage` under `.pi/opencode` with `OPENCODE_API_KEY` for default `opencode-go`; profile-specific ChatGPT OAuth auth files remain for `openai-codex`.
- **Logs:** JSON/JSONL/TSV artifacts under `logs/`.
- **Workspace isolation:** Fresh per-trial working directory under a generated workspace root.

### Rationale for Python BitGN Proxy

Current project evidence shows BitGN ConnectRPC packages are readily available in Python. A clean npm/TypeScript BitGN client was not found during kickoff research. Therefore the first implementation should keep BitGN RPC in Python and expose it to Pi as a hidden proxy process. This is acceptable because the agent does not see or call shell commands; the proxy is an implementation detail behind first-class Pi tools.

TypeScript BitGN protocol bindings are deferred until the dev loop works.

---

## 5. Native Environment Tool Surface

The trial-solving agent works against a task workspace tool surface.

### Tool Names

The ECOM runtime tool surface is:

| Tool | Purpose |
|------|---------|
| `tree` | Return an ECOM runtime path tree. |
| `list` | List an ECOM path. |
| `read` | Read an ECOM resource with `content_type`, `sha256`, and `truncated` metadata. |
| `search` | Search ECOM text resources by pattern. |
| `find` | Find ECOM paths by name and `kind`. |
| `stat` | Inspect exact path metadata and writability. |
| `exec` | Run an allowed ECOM runtime command by `path`, `args`, and `stdin`; currently outside mutation/audit gates. |
| `write` | Write an ECOM resource with `if_match_sha256`. |
| `delete` | Delete an exact ECOM path. |
| `outcome` | Record the procedural outcome decision before mutation planning. |
| `mutation_plan` | Declare exact `write/delete` side effects before mutation. |
| `answer` | Submit final task answer, outcome, and refs. |

These names intentionally overlap with familiar file-operation verbs. The trial agent should not receive Pi built-in `read`, `write`, `grep`, `find`, `ls`, or `bash` for solving BitGN tasks, because those would target the local workspace and recreate the old "local vs remote" confusion.

### Support Tools

The support tool surface is intentionally small:

| Tool | Purpose |
|------|---------|
| `todo` | Maintain a soft ordered plan similar to Codex `update_plan`. |
| `load_skill` | Load harness-owned skill instructions lazily from the manifest. |

The agent submits the outcome through `answer.outcome` in `standard` and `strict`, or through the validated CodeAct proposal in `codeact-preview`.

### Tool Boundary Rules

- Agent-facing task tools operate on the task workspace.
- BitGN API clients, auth, retries, and transport live below the tool boundary.
- No agent-visible shell command named `bitgn` is part of the solution path.
- Agent-facing prompts must not explain proxy, transport, remote/local mechanics, or local skill-file exceptions.
- Tool results should be formatted for direct reasoning, but details should retain structured data for logs.
- Unsupported runtime operations return explicit tool errors rather than silently falling back.
- The mode-specific completion path is the only successful completion path for a trial: `answer` in `standard` and `strict`, `commit_solution` in `codeact-preview`.
- Basic `answer.refs` validation rejects planning/support refs.

### Local Python Support

The project still supports a Python environment for orchestration, proxy code, tests, and optional scratch computation. Scratch computation must be explicit and isolated; it must not become another way to read or mutate BitGN task data outside the native trial tools.

### Harness Modes

- `standard` is the default demo mode. It keeps the native tool flow, outcome gate, and self-review gate.
- `strict` attaches the checklist layer, ordered checkpoints, and the strict-mode skill bundle.
- `codeact-preview` attaches the CodeAct proposal/commit layer, the `codeact-task-solver` skill, and an ECOM inspection/command native tool plane (`tree/list/read/search/find/stat/exec`).

---

## 6. Component Design

### Pi Harness CLI

Owns user-facing commands and session execution.

Responsibilities:
- parse benchmark/session/session-smoke commands,
- choose provider/runtime/profile/model/thinking settings,
- create per-trial workspaces,
- start Pi agent sessions,
- stream and persist session events,
- enforce timeouts and watchdog behavior.

### BitGN Proxy

Owns all BitGN HarnessService and Runtime RPC calls.

Responsibilities:
- `get_benchmark`, `start_run`, `start_trial`, `end_trial`, `submit_run`,
- runtime operations for ECOM,
- map transport/protobuf errors to structured proxy errors,
- provide a stable JSON protocol to the TypeScript Pi layer.

### Native Tool Extension

Registers the trial tools in Pi.

Responsibilities:
- expose `tree`, `list`, `read`, `search`, `find`, `stat`, `exec`, `write`, `delete`, `outcome`, `mutation_plan`, and `answer`,
- validate arguments with strict schemas,
- normalize path arguments where useful,
- attach prompt snippets/guidelines that name each tool explicitly,
- record tool call details for post-mortem analysis.

### Todo Extension

Provides the agent's internal todo tool.

Responsibilities:
- let the agent submit a full ordered plan during a task,
- support `pending`, `in_progress`, and `completed` statuses with at most one `in_progress` item,
- log todo snapshots for observability,
- keep todo use independent from task file mutations, answer validity, and audit success.

### Skill Loader

Provides lazy access to harness-owned skills.

Responsibilities:
- expose a compact skill manifest to the agent,
- load skill bodies only when requested,
- keep skills as guidance rather than runtime blockers,
- provide outcome-selection and self-review guidance through harness-owned skill bodies.

### Audit And Recovery

Owns completion validation and recovery.

Responsibilities:
- detect whether a native `answer` was accepted,
- report missing accepted `answer` as the only blocking audit failure,
- run same-agent final-answer recovery when `answer` is missing,
- keep non-completion diagnostics as observability rather than run blockers.

### Runtime Template

Per-trial workspace template.

Responsibilities:
- include task-facing AGENTS.md,
- include Pi project settings required for native tool mode,
- avoid secrets and task data in committed files.

### Profile Manager

Owns ChatGPT OAuth profile selection and failover.

Responsibilities:
- map profile names to Pi auth storage paths,
- rotate profile groups,
- detect auth/quota/runtime/server/stall failures,
- support standby failover after failed recovery or recoverable provider/profile/runtime failures.

---

## 7. Code Organization Pattern

Planned source layout:

```text
src/
├── README.md
├── pi_harness/                 # TypeScript Pi session runner and CLI
│   └── skills/                 # Harness-owned split skill bodies
├── pi_extensions/
│   ├── bitgn_trial_tools/       # Native BitGN tool extension
│   ├── harness_skills/          # load_skill harness extension
│   └── todo/                    # Internal todo extension
├── bitgn_proxy/                 # Python BitGN RPC proxy
├── runtime_template/            # Agent workspace template
│   └── AGENTS.md
└── shared/                      # Shared schemas/config docs if needed

tests/
├── proxy/                       # Python proxy tests with mocked clients
├── tools/                       # Tool schema/format tests
└── smoke/                       # Minimal session/session-smoke tests
```

The exact physical layout may be adjusted during W1B if Pi package discovery imposes a clearer convention.

---

## 8. Core Data Models

- **BenchmarkInfo:** benchmark id, harness id, policy, task previews/hints.
- **TrialInfo:** trial id, task id, instruction, harness URL, harness type.
- **TrialToolCall:** tool name, arguments, result summary, duration, error.
- **TrialOutcome:** task id, score, attempts, duration, exit/error state.
- **AuditValidation:** answer-only validation result; missing accepted `answer` is the only blocking audit finding.
- **Profile:** profile id, auth storage path, exhaustion state.
- **RunSummary:** run id, task outcomes, average score, logs paths.

---

## 9. Non-Goals and Boundaries

- No prod benchmark optimization before the dev loop is reliable.
- No full TypeScript BitGN RPC implementation in the first milestone.
- No multi-agent task-solving architecture in the first milestone.
- No manual human decisions during leaderboard-style runs.
- No broad smoke-test matrix as an architecture requirement; keep contract tests focused on the runtime completion path.

---

## 10. Success Criteria

| Area | Target |
|------|--------|
| Dev benchmark score | Strong closure-safe score on `bitgn/ecom1-dev`. |
| Native interface | Trial agent solves using Pi custom tools, not shell `bitgn` commands. |
| Baseline inheritance | Old AGENTS.md runs as one file first; only CLI tool references are mechanically rewritten to native tools. |
| Workspace isolation | Every trial gets a fresh generated workspace. |
| Completion audit | Blocking audit only fails missing accepted `answer`. |
| Final answer recovery | Missing accepted `answer` triggers same-agent recovery before retry/failover. |
| Todo compatibility | Internal todo behaves like a Codex-style soft ordered plan. |
| Auth/profile handling | Multiple ChatGPT OAuth profiles can be selected and rotated. |
| Observability | Per-trial prompts, tool calls, answers, score details, and errors are logged. |
| Failure handling | Auth/quota/runtime/server/stall failures are detected clearly, unsafe trials are left open, agent state is preserved, and recoverable infrastructure failures can fail over to another profile. |

---

## 11. Key Conventions & Logging

- **Fail-fast:** Contradictory runtime state should fail loudly.
- **One visible task interface:** trial tools are the only way to access remote task data.
- **Answer-only hard audit:** missing accepted `answer` is the only blocking audit finding.
- **Structured logs:** prefer JSON/JSONL with stable keys.
- **Prompt changes require measurement:** any AGENTS.md or skill edit should be followed by targeted dev runs.
- **Minimal runtime tests:** verify core contracts around tool surface, answer submission, recovery, todo shape, and reporting.
- **Compare against baseline:** preserve enough logs to compare Pi-native behavior with old Codex CLI behavior.
- **No secret leakage:** OAuth files and BitGN API keys must never enter workspaces, logs, or git.
- **Local docs:** `src/` and meaningful implementation subdirectories should have README maps once created. Runtime templates and generated workspaces must not receive README maps unless explicitly required by the runtime contract.
