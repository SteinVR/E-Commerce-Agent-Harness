# Project Architecture: BitGN-PI

> This document is the single source of truth for the project's logic, design, and behavior.

---

## 0. Original Intent

```text
# About
Данный проект является идейным продолжением проекта /Users/steinv/Projects/BitGN-Competition.
BitGN-Competition основан на Codex CLI Harness, данный проект будет основан на персонализированном PI Agents Harness под задачи BitGN-Competition.

# Task Statement
Разработать работающую систему - harness на основе PI Agents, для решения задач BitGN-Competition.
Система должна поддерживать AGENTS.md, Skills, internal todo, python environment, а так же быть максимально нативной для решения задач BitGN-Competition.

# Request
Поскольку агент BitGN-Competition показал неплохие результаты, я предполагаю наследование ключевых элементов.
Что должно быть:
- Авто подгружаемый AGENTS.md - наследуется от BitGN-Competition.
- User prompt, skills так же наследуются от BitGN-Competition с возможной последующей корректировкой. Агент должен уметь взаимодействовать с механизмом skills.
- Инструмент TODO для агента.
- Отдельная среда - директория для работы агента, обновляемая каждую новую задачу.
- Авторизация через oAuth ChatGPT для использования моделей по подписке. А так же механизм нескольких профилей - аналогично тому, что было в BitGN-Competition.

Отличия от BitGN-Competition:
- Сделать явное, нормальное прокси заместо вызова команд через cli wrappers bitgn -- чтобы агент наиболее нативно принадлежал среде соревнования и решал задачи без лишнего friction.
```

---

## 1. Project Idea & Philosophy

BitGN-PI is a Pi Coding Agent based harness for solving BitGN PAC tasks on `bitgn/pac1-dev`.

The project inherits the proven behavioral layer from `BitGN-Competition`: the agent AGENTS.md logic, verification skill, per-trial workspace isolation, ChatGPT OAuth profile rotation, and run logging. The major architectural change is the runtime interface: the agent must not solve tasks through a shell-visible `bitgn` CLI wrapper. The BitGN runtime must be exposed as native Pi tools with the same semantic operations as the competition environment.

Primary success target: score above `40/43` on `bitgn/pac1-dev`.

### Philosophy

BitGN-PI optimizes the Pi harness for the competition environment. The goal is maximum practical convenience for the agent when working inside that environment.

- Make the agent live as natively as possible in the competition environment.
- Keep harness mechanics outside the agent's task environment.
- Preserve the proven BitGN-Competition behavioral baseline before splitting it into skills.
- Prefer a working dev-benchmark loop over premature prod optimization.

#### Decisions

1. **Separate task plane and harness plane.** Task data, task files, task actions, and task capabilities belong to the task plane. Skills, policy, audit, gates, orchestration, and scoring support belong to the harness plane. A single tool or path namespace must not mix both planes.
2. **Expose a clean competition-shaped task environment.** The agent's task environment must not contain agent-visible facade, proxy, or compatibility layers. Harness implementation details may exist below the runtime boundary, but they must not become part of the agent's conceptual task environment.
3. **Skills are a harness mechanism.** Skill files are not task data and must not be loaded through task-data tools. Skill loading, skill manifests, skill audit, and skill versioning are owned by the harness plane.
4. **Use lazy, agent-directed skill loading.** The agent receives a compact skill manifest with names, descriptions, and use conditions. It loads a skill only when the skill becomes relevant to the current task phase or domain.
5. **Do not preload unrelated domain skills.** Domain skills such as mail, calendar, CRM, or workflow instructions must not be injected into every task by default. Broad procedural skills may be available, but full skill bodies are loaded at the point of need.
6. **Outcome decision is a point-of-need skill.** Outcome decision instructions remain a skill and are loaded when the agent reaches the decision point. They are not injected wholesale into the first turn.
7. **Enforce procedural correctness with hooks and gates.** Rules such as outcome-before-mutation must be enforced by harness runtime hooks around tool calls, mutation permissions, outcome declarations, and final answer validation, not only by AGENTS.md text.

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
   - inherited AGENTS.md behavioral baseline adapted to native tools,
   - inherited `verification` skill,
   - native BitGN trial tools,
   - internal todo tool,
   - no local shell/file tools for task data.
6. Agent solves the task using native trial tools and must finish through the native `answer` tool.
7. Harness ends the trial and writes logs.
8. User runs full `bitgn/pac1-dev` sessions, studies failed tasks, and updates prompt/skills/tooling.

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

## 5. Native Trial Tool Surface

The trial-solving agent sees a BitGN-native tool surface, not `bitgn <command>` strings.

### Tool Names

The initial PCM tool surface is:

| Tool | Purpose |
|------|---------|
| `context` | Return canonical runtime time/context. |
| `tree` | Return a remote directory tree. |
| `list` | List a remote directory. |
| `read` | Read a remote file, optionally numbered or ranged. |
| `search` | Search remote files by regex/pattern. |
| `find` | Find remote files/directories by name/type. |
| `write` | Write a remote file. |
| `delete` | Delete a remote file. |
| `mkdir` | Create a remote directory. |
| `move` | Move or rename a remote path. |
| `answer` | Submit final task answer, outcome, and refs. |

These names intentionally overlap with familiar file-operation verbs. The trial agent should not receive Pi built-in `read`, `write`, `grep`, `find`, `ls`, or `bash` for solving BitGN tasks, because those would target the local workspace and recreate the old "local vs remote" confusion.

### Tool Boundary Rules

- Agent-facing tools are Pi custom tools.
- BitGN API clients, auth, retries, and transport live below the tool boundary.
- No agent-visible shell command named `bitgn` is part of the solution path.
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
- expose `context`, `tree`, `list`, `read`, `search`, `find`, `write`, `delete`, `mkdir`, `move`, `answer`,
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
- include inherited AGENTS.md as one file, with `bitgn <command>` tool-reference text mechanically adapted to native Pi tool calls,
- include inherited `verification` skill,
- include Pi project settings required for native tool mode,
- avoid secrets and task data in committed files.

### Profile Manager

Owns ChatGPT OAuth profile selection and failover.

Responsibilities:
- map profile names to Pi auth storage paths,
- rotate profile groups,
- detect auth/quota failures,
- support mid-trial watchdog-based re-dispatch instead of only between-trial retry.

---

## 7. Code Organization Pattern

Planned source layout:

```text
src/
├── README.md
├── pi_harness/                 # TypeScript Pi session runner and CLI
├── pi_extensions/
│   ├── bitgn_trial_tools/       # Native BitGN tool extension
│   └── todo/                    # Internal todo extension
├── bitgn_proxy/                 # Python BitGN RPC proxy
├── runtime_template/            # Agent workspace template
│   ├── AGENTS.md
│   └── .pi/skills/verification/SKILL.md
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
| Failure handling | Quota/auth/stall failures are detected clearly and can be retried on another profile. |

---

## 11. Key Conventions & Logging

- **Fail-fast:** Contradictory runtime state should fail loudly.
- **One visible task interface:** trial tools are the only way to access remote task data.
- **Structured logs:** prefer JSON/JSONL with stable keys.
- **Prompt changes require measurement:** any AGENTS.md or skill edit should be followed by targeted dev runs.
- **Compare against baseline:** preserve enough logs to compare Pi-native behavior with old Codex CLI behavior.
- **No secret leakage:** OAuth files and BitGN API keys must never enter workspaces, logs, or git.
- **Local docs:** `src/` and meaningful implementation subdirectories should have README maps once created. Runtime templates and generated workspaces must not receive README maps unless explicitly required by the runtime contract.
