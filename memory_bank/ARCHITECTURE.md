# Project Architecture: BitGN-PI

> This document is Architecture of the project: the single source of truth for the project's logic, design, and behavior.

---

## 0. User Intent

```text
# About
Данный проект является идейным продолжением проекта /Users/steinv/Projects/BitGN-Competition. 
BitGN-Competition основан на Codex CLI Harness, данный проект будет основан на персонализированном PI Agents Harness под задачи BitGN-Competition.

# Task Statement
Разработать работающую систему - harness на основе PI Agents, для решения задач BitGN-Competition.
Система должна поддерживать Skills, internal todo, python environment, а так же быть максимально нативной для решения задач BitGN-Competition.

# Request
Поскольку агент BitGN-Competition показал неплохие результаты, я предполагаю наследование ключевых элементов. 
Что должно быть:
- SystemPrompt наследующий содержание AGENTS.md
- Инструмент TODO для агента
- Skills
- Hooks
- Отдельная среда - директория для работы агента, обновляемая каждую новую задачу. 
- Авторизация через oAuth ChatGPT для использования моделей по подписке. А так же механизм нескольких профилей - аналогично тому, что было в BitGN-Competition.

# Уточнения
- В данном проекте PI harness оптимизируется под среду соревнования, с целью достижения максимального удобства работы со средой соревнования для агента. Философия - сделать так, чтобы агент максимально нативно жил в среде соревнования и не знал о внешней ее природе.
- Элементы PI Harness должны быть максимально схожи с подобными элеменатми из Codex CLI Harness, поскольку ключевая модель gpt-5.4-mini оптимизирована на Codex CLI и так будет достигаться наибольшая совместимость. 
- Должен быть реализован механизм дублирования сред задач в локальные директории. 1 агент - 1 задача, каждый агент живет внутри директории отдельных задач.
```

---

## 1. Project Idea & Philosophy

BitGN-PI is a Pi Coding Agent based harness for solving BitGN PAC tasks on `bitgn/pac1-dev`.

The project inherits the proven behavioral layer from `BitGN-Competition`: the agent AGENTS.md logic, verification content now split into harness-owned skills, per-trial workspace isolation, ChatGPT OAuth profile rotation, and run logging. The major architectural target is the agent-facing runtime interface: the solver must see a competition-shaped task workspace, not BitGN transport details, proxy mechanics, remote/local explanations, or a shell-visible `bitgn` CLI wrapper.

Primary success target: score above `40/43` on `bitgn/pac1-dev`.

### Philosophy

BitGN-PI optimizes the Pi harness for the competition environment. The goal is maximum practical convenience for the agent when working inside that environment.

- Make the agent live as natively as possible in the competition environment.
- Keep harness mechanics outside the agent's task environment.
- Preserve the proven BitGN-Competition behavioral baseline before splitting it into skills.
- Prefer a working dev-benchmark loop over premature prod optimization.

#### Decisions

- Separate task plane and harness plane.
- Hide harness mechanics from the task environment.
- Keep skills harness-owned, not task data.
- Load skills lazily from a compact manifest.
- Do not preload unrelated domain skills.
- Load outcome decision at the point of need.
- Enforce procedural rules with runtime hooks and gates.

#### Native Environment

- The agent-facing model is a task workspace.
- Do not expose BitGN transport, proxy, or remote/local mechanics to the solver.
- Put competition-critical harness instructions in the Pi Harness system prompt, not the runtime AGENTS.md.
- Keep trial AGENTS.md authoritative for task-specific environment rules.
- Make the Pi Harness system prompt competition-specific, not generic Pi coding-assistant text.
- Present tools compactly by plane: task workspace tools, harness tools, and skills.
- Defer CodeAct; task side effects must still go through task workspace tools.

#### Parallelism

- Concurrency is session-based, not profile-based.
- One healthy primary profile may run many concurrent task sessions.
- Default concurrency is `5` sessions and must be configurable by CLI flag.
- Standby profiles stay queued for normal work and take over on recoverable profile/infrastructure failures, including auth, quota, runtime/server, and stall failures.
- Profile count must not cap normal session parallelism.

#### Trial Lifecycle Safety

- `endTrial` is a scoring/closure operation and must only run after a closure-safe attempt: accepted `answer`, clean audit validation, and no provider/profile/runtime error.
- If a profile, quota, auth, server/runtime, stall, provider, or unknown attempt error occurs, the trial must be left open and the run must not be submitted.
- Failed or unsafe attempts must preserve enough state for post-mortem or manual recovery: audit path, workspace snapshots, Pi session id/file path, and a persisted Pi session-state artifact.
- Session and playground-suite reports must retain unsafe final attempts as left-open outcomes with closure reason, scheduler attempt attribution, audit path, Pi session id, and Pi session file path; reporting must not silently drop an unclosed trial.
- Retries may continue from the same open trial when safe. If retrying would risk duplicating already-applied task side effects, the harness must stop retrying that trial, leave it open, log `trial_closure_skipped`, and block run submission.
- `submitRun` must not be forced by default. Submission is allowed only after every expected trial has a closure-safe scored outcome and clean audit.
- Harness timeouts must not be shorter than the inherited BitGN-Competition baseline of 20 minutes per trial. Any stall watchdog default or configured floor must be at least that baseline unless the user explicitly approves a lower competition-mode timeout.

---

## 2. Project Body

- **Type:** Automated benchmark harness plus Pi custom tool layer.
- **Primary interface:** CLI commands for `benchmark`, `playground`, `session`, and `submit`.
- **Agent runtime:** Programmatic Pi Coding Agent session, not Codex CLI.
- **Model provider:** Pi `openai-codex` provider through ChatGPT OAuth.
- **Initial benchmark:** `bitgn/pac1-dev`.
- **Initial model target:** `gpt-5.4-mini` with `xhigh` thinking, matching the strongest known prior baseline.

---

## 3. User Workflow

1. User logs into one or more Pi ChatGPT/Codex profiles.
2. User runs a single playground task to smoke-test the harness.
3. Harness starts a BitGN trial through the BitGN Harness API.
4. Harness creates a fresh task workspace from the runtime template.
5. Harness starts a Pi agent session with:
   - competition-specific Pi Harness system prompt,
   - compact task workspace tool surface,
   - harness-owned skills,
   - harness tools such as internal todo,
   - no local shell/file tools for task data.
6. Agent solves the task using native trial tools and must finish through the native `answer` tool.
7. Harness ends the trial only after a closure-safe attempt; otherwise it leaves the trial open, preserves agent state, writes logs, and blocks submission.
8. Session orchestration runs configured parallel sessions through the primary healthy profile and uses standby profiles for recoverable profile/infrastructure failover.
9. User runs full `bitgn/pac1-dev` sessions, studies failed tasks, and updates prompt/skills/tooling.

---

## 4. Technology Decisions

- **Pi layer:** TypeScript on Node.js, using `@earendil-works/pi-coding-agent`.
- **BitGN RPC layer:** Python 3.11+ initially, using the existing Buf-generated BitGN Python packages.
- **Package managers:** npm for Pi/TypeScript, `uv` for Python.
- **Auth:** Pi `AuthStorage`/profile-specific auth files for ChatGPT OAuth credentials.
- **Logs:** JSON/JSONL/TSV artifacts under `logs/`.
- **Workspace isolation:** Fresh per-trial working directory under a generated workspace root.

### Rationale for Python BitGN Proxy

Current project evidence shows BitGN ConnectRPC packages are readily available in Python. A clean npm/TypeScript BitGN client was not found during kickoff research. Therefore the first implementation should keep BitGN RPC in Python and expose it to Pi as a hidden proxy process. This is acceptable because the agent does not see or call shell commands; the proxy is an implementation detail behind first-class Pi tools.

Rewriting BitGN protocol bindings in TypeScript is deferred until the dev loop works.

---

## 5. Native Environment Tool Surface

The trial-solving agent sees task workspace tools, not transport details, proxy mechanics, or `bitgn <command>` strings.

### Tool Names

The initial PCM tool surface is:

| Tool | Purpose |
|------|---------|
| `context` | Return canonical runtime time/context. |
| `tree` | Return a task workspace directory tree. |
| `list` | List a task workspace directory. |
| `read` | Read a task workspace file, optionally numbered or ranged. |
| `search` | Search task workspace files by regex/pattern. |
| `find` | Find task workspace files/directories by name/type. |
| `write` | Write a task workspace file. |
| `delete` | Delete a task workspace file. |
| `mkdir` | Create a task workspace directory. |
| `move` | Move or rename a task workspace path. |
| `answer` | Submit final task answer, outcome, and refs. |
| `checklist` | Maintain the harness-owned ordered checkpoint list for mandatory procedural evidence. |

These names intentionally overlap with familiar file-operation verbs. The trial agent should not receive Pi built-in `read`, `write`, `grep`, `find`, `ls`, or `bash` for solving BitGN tasks, because those would target the local workspace and recreate the old "local vs remote" confusion.

### Tool Boundary Rules

- Agent-facing task tools operate on the task workspace.
- BitGN API clients, auth, retries, and transport live below the tool boundary.
- No agent-visible shell command named `bitgn` is part of the solution path.
- Agent-facing prompts must not explain proxy, transport, remote/local mechanics, or local skill-file exceptions.
- Tool results should be formatted for direct reasoning, but details should retain structured data for logs.
- Unsupported runtime operations return explicit tool errors rather than silently falling back.
- `answer` is the only successful completion path for a trial.

### Local Python Support

The project still supports a Python environment for orchestration, proxy code, tests, and optional scratch computation. Scratch computation must be explicit and isolated; it must not become another way to read or mutate BitGN task data outside the native trial tools.

---

## 6. Component Design

### Pi Harness CLI

Owns user-facing commands and session execution.

Responsibilities:
- parse benchmark/session/playground commands,
- choose profile/model/thinking settings,
- create per-trial workspaces,
- start Pi agent sessions,
- stream and persist session events,
- enforce timeouts and watchdog behavior.

### BitGN Proxy

Owns all BitGN HarnessService and Runtime RPC calls.

Responsibilities:
- `get_benchmark`, `start_run`, `start_trial`, `start_playground`, `end_trial`, `submit_run`,
- runtime operations for PCM and later mini harnesses,
- map transport/protobuf errors to structured proxy errors,
- provide a stable JSON protocol to the TypeScript Pi layer.

### Native Tool Extension

Registers the trial tools in Pi.

Responsibilities:
- expose `context`, `tree`, `list`, `read`, `search`, `find`, `write`, `delete`, `mkdir`, `move`, `answer`, `checklist`,
- validate arguments with strict schemas,
- normalize path arguments where useful,
- attach prompt snippets/guidelines that name each tool explicitly,
- record tool call details for post-mortem analysis.

### Todo Extension

Provides the agent's internal todo tool.

Responsibilities:
- let the agent create/list/update todos during a task,
- store todo state in Pi session entries,
- keep todo use independent from task file mutations.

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
- support mid-trial watchdog-based re-dispatch instead of only between-trial retry.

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
│   ├── checklist/              # Harness checklist extension
│   ├── harness_skills/          # load_skill harness extension
│   └── todo/                    # Internal todo extension
├── bitgn_proxy/                 # Python BitGN RPC proxy
├── runtime_template/            # Agent workspace template
│   └── AGENTS.md
└── shared/                      # Shared schemas/config docs if needed

tests/
├── proxy/                       # Python proxy tests with mocked clients
├── tools/                       # Tool schema/format tests
└── smoke/                       # Playground/dev smoke tests
```

The exact physical layout may be adjusted during W1B if Pi package discovery imposes a clearer convention.

---

## 8. Core Data Models

- **BenchmarkInfo:** benchmark id, harness id, policy, task previews/hints.
- **TrialInfo:** trial id, task id, instruction, harness URL, harness type.
- **TrialToolCall:** tool name, arguments, result summary, duration, error.
- **TrialOutcome:** task id, score, attempts, duration, exit/error state.
- **Profile:** profile id, auth storage path, exhaustion state.
- **RunSummary:** run id, task outcomes, average score, logs paths.

---

## 9. Non-Goals and Boundaries

- No prod benchmark optimization before the dev loop is reliable.
- No shell-visible `bitgn` CLI as the agent's task interface.
- No full TypeScript BitGN RPC rewrite in the first milestone.
- No multi-agent task-solving architecture in the first milestone.
- No prompt/skill refactor before a whole-AGENTS.md baseline exists.
- No manual human decisions during leaderboard-style runs.

---

## 10. Success Criteria

| Area | Target |
|------|--------|
| Dev benchmark score | `>40/43` on `bitgn/pac1-dev`. |
| Native interface | Trial agent solves using Pi custom tools, not shell `bitgn` commands. |
| Baseline inheritance | Old AGENTS.md runs as one file first; only CLI tool references are mechanically rewritten to native tools. |
| Workspace isolation | Every trial gets a fresh generated workspace. |
| Auth/profile handling | Multiple ChatGPT OAuth profiles can be selected and rotated. |
| Observability | Per-trial prompts, tool calls, answers, score details, and errors are logged. |
| Failure handling | Auth/quota/runtime/server/stall failures are detected clearly, unsafe trials are left open, agent state is preserved, and recoverable infrastructure failures can fail over to another profile. |

---

## 11. Key Conventions & Logging

- **Fail-fast:** Contradictory runtime state should fail loudly.
- **One visible task interface:** trial tools are the only way to access remote task data.
- **Structured logs:** prefer JSON/JSONL with stable keys.
- **Prompt changes require measurement:** any AGENTS.md or skill edit should be followed by targeted dev runs.
- **Compare against baseline:** preserve enough logs to compare Pi-native behavior with old Codex CLI behavior.
- **No secret leakage:** OAuth files and BitGN API keys must never enter workspaces, logs, or git.
- **Local docs:** `src/` and meaningful implementation subdirectories should have README maps once created. Runtime templates and generated workspaces must not receive README maps unless explicitly required by the runtime contract.
