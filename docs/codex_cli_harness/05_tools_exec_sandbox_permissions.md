# Tools, Exec, Sandbox And Permissions

## Зона ответственности

Этот файл описывает слой побочных эффектов: tool specs, shell execution, apply_patch, approvals, permission profiles and platform sandbox backends.

Кодовая зона upstream:

```text
codex-rs/tools/src/
codex-rs/core/src/exec.rs
codex-rs/core/src/exec_policy.rs
codex-rs/core/src/mcp_tool_call.rs
codex-rs/core/src/apply_patch.rs
codex-rs/sandboxing/
codex-rs/linux-sandbox/
codex-rs/windows-sandbox-rs/
codex-rs/execpolicy/
docs/sandbox.md
docs/execpolicy.md
```

## Tool Contract

Tools are not just functions. A good Codex tool contract includes:

- model-visible name and description;
- input schema;
- output shape;
- error shape;
- approval/permission behavior;
- whether it mutates state;
- whether output is safe to feed back into the model;
- truncation and display behavior;
- audit/event mapping.

Upstream `codex-rs/tools/src/` separates tool definitions, specs, payloads, output, execution and discovery. That separation is worth copying in spirit: tool text, validation and execution should not be tangled.

## Built-In Side Effects

The model can request several categories of action:

| Category | Responsibility |
|----------|----------------|
| Shell command | Run a process with cwd/env/sandbox/approval policy. |
| Apply patch / file change | Mutate files through a controlled patch path. |
| MCP tool | Call an external MCP server tool with a typed result. |
| Dynamic tool | Call a tool supplied by app-server/client runtime. |
| Request permissions/input | Ask user/client for approval or missing information. |
| Web/search/image/etc | Capability-specific tool paths when enabled. |

For benchmark harnesses, fewer is usually better. Every extra tool widens the behavioral surface and complicates audit.

## Approvals

Approvals are a runtime control mechanism, not prompt text. The model may propose an action; the harness decides:

- auto-allow;
- deny;
- ask user/client;
- amend policy;
- block until an answer arrives.

Approval policy belongs near execution, because the full risk is known only after command/tool arguments are materialized.

BitGN-PI implication: outcome-before-mutation cannot be only an instruction in the prompt. It must be enforced where `write`, `delete`, `move` and `answer` execute.

## Sandbox And Permission Profiles

Codex supports sandboxing across platforms:

- macOS Seatbelt through `/usr/bin/sandbox-exec`;
- Linux bubblewrap / Landlock paths, depending on policy shape;
- Windows sandbox/restricted token/elevated behavior with platform-specific constraints.

Upstream has both legacy `sandbox_mode` concepts and newer split filesystem/permissions policy concepts. The practical abstraction is:

```text
intent: what should this turn be allowed to read/write/network?
  -> resolved permission profile
  -> platform sandbox backend
  -> execution result or denial
```

The model should not need to understand Seatbelt, bubblewrap or Windows token mechanics. Those are harness-plane details.

## Exec Policy

Exec policy is the bridge between "the model wants to run a command" and "the runtime permits this command under current rules".

Responsibilities:

- command parsing/canonicalization where possible;
- warning or denial for risky commands;
- approval request generation;
- configured allow/deny prefixes;
- platform-specific fallback behavior;
- clear error messages when policy cannot be safely enforced.

In BitGN-PI, analogous policy should exist for task mutations:

- which task paths can be mutated;
- whether answer/outcome exists before mutation;
- which operations are finalizing;
- which operations require validation/audit events.

## Shell Environment

Shell execution needs more than command string:

- cwd;
- env policy;
- timeout;
- stdout/stderr capture;
- PTY vs non-PTY;
- stdin handling;
- process termination;
- output truncation;
- event streaming.

Do not hide this behind a generic "run command" abstraction if the harness relies on exact auditability.

## Apply Patch

Codex treats patch application as a first-class side-effect path. This is better than letting the model perform arbitrary file writes through shell redirection:

- patch grammar is constrained;
- file edits are visible as file-change items;
- approvals can be patch-specific;
- diffs can be rendered and stored;
- failure modes are explicit.

BitGN-PI currently uses native task write/move/delete tools, not apply_patch. That is fine. The principle to inherit is "structured mutation beats arbitrary shell mutation".

## Output Handling

Tool output must be normalized before returning to the model:

- preserve essential stdout/stderr/result fields;
- truncate large output deterministically;
- include exit status or tool error;
- avoid dumping binary or huge logs into context;
- store richer raw artifacts in audit when needed.

For BitGN-PI, task file reads/searches should be similarly bounded and auditable. The solver should get enough data to reason, while logs retain enough detail for post-mortem.

## Dangerous Couplings

Avoid these:

- tool description says one thing, executor does another;
- prompt asks for safety behavior, executor does not enforce it;
- sandbox denial looks like command success;
- tool output is too lossy for the model but raw logs are the only recovery path;
- local shell accidentally becomes a second task-data channel;
- hidden proxy errors are reported as no-answer solver failures.

These are not stylistic concerns. They directly reduce benchmark score and make failures hard to classify.

