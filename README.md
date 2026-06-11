# E-Commerce Agent Harness

A harness for running an autonomous agent against the **BitGN ECOM1** e-commerce agent
benchmark, where scoring is based on the agent's tool calls and state changes rather
than the text it produces.

The agent's reasoning comes from a third-party coding-agent SDK and an LLM. This project
is the runtime around it: it isolates the agent from the harness internals, gates its
side effects, decides when a trial can be safely closed, and records an audit of every
attempt. The goal is an agent run that is safe to submit and easy to explain after the
fact.

Built for the **[BitGN Agent Challenge: E-commerce (ECOM1)](https://bitgn.com)**, a
deterministic benchmark and competition for personal, trustworthy autonomous agents.

---

## What the benchmark demands

The environment grades observable outcomes, which shapes the whole design:

- **Side-effect scoring.** Correct state changes, required references/flags, and the
  absence of forbidden actions — answer style is not graded.
- **Adversarial inputs.** Customer messages and logs are untrusted input, not policy, so
  the agent needs prompt-injection resistance.
- **Exact commerce reasoning.** IDs, dates, amounts, and order/payment/fraud boundaries
  have to be tracked exactly.
- **Determinism.** Every run should be explainable and replayable.

These are hard to guarantee with prompts alone, so the harness enforces them in the
runtime around the agent.

---

## Architecture

```mermaid
flowchart TD
  CLI[npm scripts / cli.ts] --> Config[config.ts<br/>env, model, profiles, timeouts]
  CLI --> Scheduler[session_scheduler.ts<br/>parallel jobs, retries, failover]
  Scheduler --> Runner[session_runner.ts<br/>one trial attempt]
  Runner --> Workspace[runtime_workspace.ts<br/>fresh per-trial workspace]
  Runner --> PiSession[Pi Coding Agent session]
  Runner --> Audit[audit_log.ts<br/>JSONL + artifacts]

  PiSession --> Prompt[prompt_builder.ts<br/>system + trial prompts]
  PiSession --> Tools[native ecom_* tools<br/>todo, checklist, load_skill]
  Tools --> Gates[outcome / mutation_plan / checklist gates]
  Tools --> ProxyClient[bitgn_proxy_client.ts]
  ProxyClient --> PythonProxy[bitgn_proxy/server.py]
  PythonProxy --> BitGN[BitGN API / runtime]

  Runner --> Validator[audit_validator.ts]
  Validator --> Lifecycle[trial_lifecycle.ts]
  Lifecycle --> Report[outcome_report.ts<br/>score / left-open / reports]
```

The system is split into two planes:

- **Task plane** — what the solving agent can see: a per-trial workspace, task
  instructions, and the native `ecom_*` task tools.
- **Harness plane** — what the agent should not use to reach task data: the BitGN API,
  the Python proxy, OAuth profiles, scheduler, audit validator, and the retry/closure
  logic.

Task data reaches the agent only through the native tools; there is no local shell or
filesystem channel to the environment. This keeps the agent working against the intended
target and removes the obvious injection and exfiltration paths.

---

## How it works

**Two-plane isolation.**
The native tools (`tree`, `list`, `read`, `search`, `find`, `stat`, `exec`, `write`,
`delete`, `answer`, …) proxy each task operation through a Python ConnectRPC bridge to
the BitGN runtime. To the agent this looks like a local workspace. Local repo files and
shell are deliberately not wired up as a data path.

**Gated side effects.**
Mutations are blocked until the agent commits to a decision. The `outcome_gate` records
the first chosen outcome (`OUTCOME_OK`, `OUTCOME_DENIED_SECURITY`,
`OUTCOME_NONE_CLARIFICATION`, `OUTCOME_NONE_UNSUPPORTED`, `OUTCOME_ERR_INTERNAL`).
`write`/`delete` are allowed only after `OUTCOME_OK` and an accepted `mutation_plan`. A
`checklist_gate` tracks ordered procedural evidence (rules read → plan → outcome
checklist → self-review) before a final answer is accepted.

**Closure-safe lifecycle.**
`endTrial` is a closure operation, so the harness calls it only for a clean attempt:
answered, no `missing_answer`, audit valid, no provider error. Otherwise the trial is
left open, its artifacts are preserved, and submission is blocked. If side effects
happened but no answer was given, a final-answer recovery re-prompts the same session
with mutations disabled.

**Audit and validation.**
Every attempt writes a JSONL audit: prompt proof, active tools, tool calls/results,
outcome decisions, mutation gates, final-answer validation, and provider events. The
`audit_validator` then checks the run was procedurally safe — no forbidden tools
(`bash`, `grep`, local file tools), task paths are not local repo paths, mutations
happened only after the gate, and self-review came before any successful answer.

**Scheduling and failover.**
A session-level scheduler runs trials in parallel and classifies recoverable failures
(`auth`, `quota`, `stall`, `runtime`) to drive profile failover; a watchdog stops hung
sessions. Three harness modes (`standard`, `strict`, `codeact-preview`) each attach their
own prompt, skills, and tool plane at session start.

---

## Trial lifecycle (closure gate)

```mermaid
flowchart TD
  Attempt[Trial attempt finished] --> Answered{Accepted answer?}
  Answered -- no --> ProviderError{Provider/runtime error?}
  ProviderError -- yes --> LeftOpen
  ProviderError -- no --> Recovery{Side effect happened?}
  Recovery -- yes --> Recover[Final-answer recovery<br/>same session, mutations disabled]
  Recover --> AnsweredAgain{Answered after recovery?}
  Recovery -- no --> LeftOpen
  AnsweredAgain -- no --> LeftOpen
  Answered -- yes --> AuditClean{Audit clean?}
  AnsweredAgain -- yes --> AuditClean
  AuditClean -- no --> LeftOpen[Leave trial open<br/>preserve artifacts, block submission]
  AuditClean -- yes --> NoError{No provider/profile/runtime error?}
  NoError -- no --> LeftOpen
  NoError -- yes --> Close[endTrial + append score + write report]
```

---

## Tech stack

- **Agent runtime:** [Pi Coding Agent SDK](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
  (`@earendil-works/pi-coding-agent`) — a programmatic agent session with a custom-only
  tool plane.
- **Model / provider:** `deepseek-v4-pro` (thinking `xhigh`) via the `opencode`
  provider; optional legacy Codex OAuth fallback (`PI_PROVIDER=openai-codex`).
- **Harness:** TypeScript on Node.js ≥ 22 (`tsx`).
- **BitGN transport:** a Python ConnectRPC proxy (`uv`, Python ≥ 3.12).

---

## Quickstart

Requirements: Node.js ≥ 22, Python ≥ 3.12 with [`uv`](https://docs.astral.sh/uv/),
`OPENCODE_API_KEY` (default provider), and `BITGN_API_KEY` for live runs.

```bash
npm install            # Node dependencies
npm run python:sync    # Python proxy environment via uv
set -a && source .env && set +a
npm run profiles:doctor
```

Run a single smoke trial (no submission):

```bash
npm run session-smoke -- --task-id t01 --parallel 1
```

Run a full benchmark session (requires `BITGN_API_KEY`):

```bash
BITGN_API_KEY=... npm run session -- --run-name dev-full --parallel 5
```

| Command | What it does |
|---------|--------------|
| `npm run benchmark` | Show benchmark metadata and the task list. |
| `npm run session-smoke -- --task-id t01` | Run one official trial without submit (smoke/debug). |
| `npm run session -- --run-name NAME` | Create an official run, solve all trials, attempt submit. |
| `npm run submit -- --run-id RUN_ID` | Submit an existing completed run. |
| `npm run profile-health` | Inspect runtime/profile health from recent audits. |

---

## Repository structure

```text
src/
├── pi_harness/        # CLI, scheduler, runner, gates, audit, validator, reports, profiles
├── pi_extensions/     # Native Pi tools: ecom_* task tools, checklist, todo, load_skill
├── bitgn_proxy/       # Python ConnectRPC bridge to the BitGN API
├── runtime_template/  # Baseline for each per-trial agent workspace
└── shared/            # Filesystem / logging helpers
tests/                 # TypeScript smoke + Python proxy protocol tests
```

Each module carries its own `README.md` documenting its script graph and
responsibilities.

---

## About the benchmark

**BitGN Agent Challenge: E-commerce (ECOM1)** is a deterministic benchmark and
competition for building personal, trustworthy autonomous agents. Participants build the
agentic core — planning loop, safe tool use, injection resistance, and protocol-compliant
outputs — and connect it to BitGN's simulated commercial world via API; BitGN scores
outcomes by observing tool calls and side effects.

- **Lead partner:** COLIBRIX ONE
- **Organizer:** BitGN
Learn more at **[bitgn.com](https://bitgn.com)**.
