# Task: W1A

**Spec:** [specs/SPEC_W1A.md](../specs/SPEC_W1A.md)

## Working Notes

Kickoff reviewed:

- `memory_bank/initial_my_request.md`
- existing Memory Bank templates
- old project `/Users/steinv/Projects/BitGN-Competition`
- Pi Coding Agent SDK, extensions, skills, OAuth, and provider docs

Important findings:

- The old solution scored well because of the instruction layer and verification skill, not because of a large framework.
- The old `bitgn` CLI bridge created an agent-visible shell command layer between the model and the BitGN runtime.
- Pi supports AGENTS.md, skills, OAuth, custom tools, and extensions.
- Pi intentionally does not ship built-in todo or plan mode; todo belongs in a custom extension.
- BitGN Python packages are available from the prior implementation; an npm/TypeScript BitGN client was not found during kickoff.

Architecture decision:

- Expose BitGN runtime operations as native Pi tools named after the runtime operations: `context`, `tree`, `list`, `read`, `search`, `find`, `write`, `delete`, `mkdir`, `move`, `answer`.
- Keep old AGENTS.md as one baseline file, but mechanically rewrite its CLI tool reference from `bitgn <command>` examples to native Pi tool usage before the first run.
- Do not expose Pi local file/bash tools to the trial-solving agent as the primary task interface.
- Keep a hidden Python proxy below the tool boundary for BitGN RPC calls.
- Target `bitgn/pac1-dev` and score `>40/43` before prod work.

## Review Findings

No open findings.

## Outcome

**Result:** Done

**Key findings:** The first milestone should not be a TypeScript rewrite of BitGN RPC or a prompt refactor. The stronger path is a Pi-native tool surface backed by the existing Python BitGN RPC knowledge, with inherited AGENTS.md kept as one adapted baseline file and the verification skill kept intact for comparability.

**Next action:** W1B - bootstrap the TypeScript/Python project environment and create the native-tool runtime template.

## Self-Review

Checked changed Memory Bank artifacts for:

- preservation of the original request,
- consistency between architecture, task board, and W1A spec,
- explicit handling of the user's branch-layout decision,
- explicit rejection of agent-visible `bitgn` CLI wrappers,
- resolution of the old AGENTS.md vs native-tool contradiction,
- concrete dev benchmark target.

No issues found during self-review.
