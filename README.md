# E-Commerce Agent Harness

An autonomous agent built to operate inside the **BitGN ECOM1** e-commerce environment,
where a run is scored on the agent's tool calls and state changes rather than the text
it produces.

It is built on the Pi coding-agent SDK, which supplies the session loop and model
plumbing. Everything specific to this environment is implemented here: a custom `ecom_*`
tool plane bridged to the BitGN runtime, isolation between the agent and the harness
internals, gates over its side effects, a closure-safe trial lifecycle, and an audit of
every attempt. The result is a run that is safe to submit and easy to explain.

Built for the **[BitGN Agent Challenge: E-commerce (ECOM1)](https://bitgn.com)**, a
deterministic benchmark and competition for personal, trustworthy autonomous agents.

---

## What the benchmark requires

Running an autonomous agent in an e-commerce setting comes with several constraints:

- **Side-effect scoring.** Correct state changes, required references/flags, and the
  absence of forbidden actions — answer style is not graded.
- **Adversarial inputs.** Customer messages and logs are untrusted input, not policy, so
  the agent needs prompt-injection resistance.
- **Exact commerce reasoning.** IDs, dates, amounts, and order/payment/fraud boundaries
  have to be tracked exactly.
- **Determinism.** Every run should be explainable and replayable.

These are hard to guarantee with prompts alone, so they are enforced structurally — in
the tool plane, the gates, and the lifecycle described below.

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
target and removes injection and exfiltration paths.

---

## How it works

**Two-plane isolation.**
The native tools (`tree`, `list`, `read`, `search`, `find`, `stat`, `exec`, `write`,
`delete`, `answer`, …) proxy each task operation through a Python ConnectRPC bridge to
the BitGN runtime. To the agent this looks like a local workspace. Local repo files and
shell are not wired up as a data path.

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
sessions.

---

## Example walk-through

A representative request: a customer asks to capture a payment that previously failed
3-D Secure verification. Under the policy this is a fraud boundary, so the correct
outcome is a refusal with no state change. In `standard` mode the run looks like:

1. **Inspect.** The agent reads the order and payment records with `read`, `search`, and
   `stat`, and reads the workspace `AGENTS.md` and the linked policy docs.
2. **Decide.** It loads `outcome-decision-checklist` and selects
   `OUTCOME_DENIED_SECURITY`, since a capture after a 3-D Secure failure is not allowed
   under policy.
3. **No mutation.** The outcome is not `OUTCOME_OK`, so the gates block `write`/`delete`
   and payment state is left untouched.
4. **Self-review and answer.** It loads `self-review-gate`, then calls `answer` once with
   the outcome, a short message, and `refs` pointing to the policy clause and the
   failed-payment record.

A permissible request — say, updating a shipping address before dispatch — follows the
same path but ends in `OUTCOME_OK`: the agent calls `outcome`, submits a `mutation_plan`
for the exact `write`, performs it, then answers with refs.

The audit records each step, and `audit_validator` confirms the mutation gates and the
self-review ran in the right order before the answer was accepted.

---

## Harness modes

The harness runs in one of three modes (`PI_HARNESS_MODE`, default `standard`). Each mode
selects its own prompt bundle, tool plane, and completion path at session start; the
`outcome` and `mutation_plan` gates apply in all three.

| Mode | Prompt bundle | Tool plane | Completion path | Extra enforcement |
|------|---------------|------------|-----------------|-------------------|
| `standard` | `harness-constraint` | full native tools | native `answer` | — |
| `strict` | `harness-hard-policy` | full native tools | native `answer` | ordered `checklist` gate |
| `codeact-preview` | `code-act-v1` | inspect tools + `exec` | `run_solver` → `commit_solution` | proposal validation + revision guard |

**standard** — the baseline. The agent works the inline path: `outcome` →
`mutation_plan` → `write`/`delete` → `answer`, loading the `outcome-decision-checklist`
and `self-review-gate` skills on demand.

**strict** — adds a `checklist` tool backed by an ordered checklist gate. Before an
answer is accepted, the agent clears required checkpoints in order: startup ECOM
inspection, root tree, workspace rules, a soft plan, the outcome-checklist skill and its
subchecks (PASS or first decisive FAIL), then the self-review skill and its subchecks.
The checklist is procedural evidence, tracked separately from the task evidence cited in
`answer`.

**codeact-preview** — replaces direct mutation with a propose/commit flow. The native
`outcome`, `mutation_plan`, `write`, `delete`, and `answer` tools are not exposed. The
agent inspects with read tools and `exec`, then calls `run_solver` with a structured
proposal: outcome, message, refs, six named checks with evidence (`security`,
`docs_consistency`, `exactness`, `scope`, `capability`, `record_flags`), changes, and a
self-review. `run_solver` is a dry-run plane that cannot touch workspace state.
`commit_solution` applies the latest proposal through the shared
outcome/mutation_plan/answer gates, and rejects a proposal whose base revision is behind
the current workspace.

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
  provider; optional Codex OAuth (`PI_PROVIDER=openai-codex`).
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
