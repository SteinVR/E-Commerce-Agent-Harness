# Context And Prompt Layer

## Зона ответственности

Этот файл описывает, как Codex Harness собирает модельно-видимый контекст: project instructions, environment context, tools/skills/apps visibility, collaboration mode, compaction and prompt hygiene.

Кодовая зона upstream:

```text
codex-rs/core/src/agents_md.rs
codex-rs/core/src/session/turn_context.rs
codex-rs/core/src/context*
codex-rs/core/src/skills.rs
codex-rs/core/src/plugins*
codex-rs/protocol/src/protocol.rs
docs/agents_md.md
docs/skills.md
```

## Context Is A Harness Product

Codex does not rely on the user prompt alone. The model-visible input is assembled from multiple sources:

| Source | Responsibility |
|--------|----------------|
| Base/developer instructions | Stable behavior and mode-specific behavior. |
| User request | The actual task turn. |
| Environment context | cwd, sandbox/permissions, date/runtime, sometimes platform or project shape. |
| AGENTS.md | Project-local instructions with scope/precedence semantics. |
| Skills instructions | Skill discovery metadata and selected skill bodies. |
| Plugins/apps/connectors instructions | What external capabilities can be selected or mentioned. |
| Tool descriptions | Available function/tool surface and schemas. |
| Compaction summary | Prior context compressed into a smaller continuation. |
| Thread history items | Persisted prior turns/items relevant to continuation. |

The result is a structured prompt input list. For debugging, upstream CLI exposes a `debug prompt-input` path in the command tree.

## AGENTS.md

AGENTS.md is the project instruction mechanism. It lets a repo define behavioral and operational rules that Codex should follow when working inside that repo.

Important harness implications:

- discovery must be scoped to cwd/workspace roots;
- multiple AGENTS.md files may have hierarchy/precedence;
- instructions are model-visible, so they should not carry secrets;
- project docs should describe stable behavior, not transient task status;
- runtime should avoid silently mixing parent-project instructions into an isolated child task when that child task is supposed to be self-contained.

For BitGN-PI this maps directly to current Native Environment work: trial AGENTS.md must be authoritative for task-specific rules, while harness mechanics belong in the Pi Harness system prompt and audit, not in files the solver reads as task data.

## Environment Context

Upstream protocol defines environment/context tags such as:

```text
<environment_context>
...
</environment_context>
```

The content can include cwd, sandbox mode, approval policy, date, platform, and other runtime facts. This block is important because it prevents the model from inferring execution conditions from vague UI text.

For a benchmark harness, environment context should be deliberately boring:

- tell the solver what workspace it is in;
- name available task tools;
- avoid explaining hidden transport/proxy implementation;
- avoid "local vs remote" language if the intended mental model is a native task workspace;
- include procedural constraints only if the runtime also enforces them.

## Skills

Skills are packaged instructions/resources/scripts that Codex can load when relevant. The context layer has two separate jobs:

1. advertise available skills compactly enough that the model can choose one;
2. inject selected skill content only when needed.

This is not the same as dumping every skill into the initial prompt. Lazy skill loading protects context budget and reduces accidental policy conflicts.

For BitGN-PI, the desired shape is:

- skills are harness-owned resources;
- solver should not read skill files through task-data tools;
- skill metadata should be small and explicit;
- loading should be auditable;
- domain skills should be loaded at point of need, not preloaded wholesale.

## Plugins, Apps, Connectors

Recent Codex exposes plugin/app/connector instructions alongside skills. These are capability advertisements. The prompt tells the model what it can mention or invoke, while the runtime controls whether the capability is actually available/authenticated.

For BitGN-PI this is mostly an anti-pattern unless the capability is competition-native. A BitGN trial solver does not need arbitrary apps/connectors. Extra capability text creates distraction and increases the chance of leaking out of the task plane.

## Tool Descriptions

The context layer and tool layer meet at tool descriptions:

- name and purpose;
- JSON schema;
- safety or approval expectations;
- examples or concise usage notes;
- output semantics.

Bad tool wording is a real harness bug. If a file tool secretly operates on task workspace but the description says "local filesystem", the model will make wrong plans. If a mutation tool does not name preconditions, the model will mutate too early.

For BitGN-PI, native task tools should be described by task-plane semantics:

- `read` reads task workspace files;
- `write` writes task workspace files;
- `answer` submits the final trial answer;
- no prompt text should say the solver is calling a proxy or remote service.

## Compaction

Compaction is the context-budget pressure valve. It turns prior thread history into a smaller summary that can be used in future turns.

Responsibilities:

- preserve open tasks, decisions, constraints and unresolved failures;
- discard redundant command output and low-value transcript chatter;
- avoid rewriting hard constraints into weaker paraphrases;
- keep enough provenance for later audit.

For BitGN-PI single-trial sessions, compaction is less central than for long coding sessions. But the same concept applies to multi-trial runs: reports should preserve high-signal failure causes and avoid giant raw transcripts as the only memory.

## Prompt Hygiene Rules For Harnesses

Strong prompt assembly should pass these checks:

- **No hidden implementation leak**: transport, OAuth storage, proxy paths and retry internals stay below the tool boundary.
- **No conflicting instruction planes**: task AGENTS.md and harness system prompt must not give incompatible tool names or completion rules.
- **No unowned capability advertisement**: if the model sees a tool/skill/app, the runtime must support it and audit it.
- **No procedural theater**: outcome-before-mutation, final validation and answer submission must be enforced, not only requested.
- **No stale route text**: docs and prompts must not mention retired profiles or old CLI commands as active paths.

## BitGN-PI Translation

The current BitGN-PI architecture is already moving in the right direction:

- `prompt_builder.ts` owns the monolithic task-workspace system prompt;
- runtime AGENTS.md is being cleaned of inherited harness instructions;
- audit validation checks prompt hygiene;
- skills are being redesigned as harness-owned lazy resources.

The main remaining risk is drift: prompt text, tool implementation and audit expectations must evolve together. If one changes without the others, the solver gets a believable but false environment.

