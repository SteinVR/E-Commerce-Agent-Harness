# Ablation Table

This document records the agreed ablation direction for simplifying the BitGN PI harness.

| System | Decision | Notes |
| --- | --- | --- |
| Native SystemPrompt | Keep | Do not shorten or rewrite. Remove only checklist sections, checklist mentions, and checklist-required workflow steps. |
| Operating Doctrine / safety rules inside prompt | Keep | Stays because Native SystemPrompt stays. |
| `answer` tool | Keep | Main and only hard completion contract. |
| `answer.outcome` codes | Keep | Outcome remains in `answer`; no separate hard procedure around it. |
| `answer.refs` basic validation | Keep | Preserve simple rejection of planning/support refs such as `todo` and `checklist`. |
| Audit validator | Simplify | Blocking validation should only detect missing accepted `answer`. Everything else must not fail the run. |
| Missing answer detection | Keep | This is the only hard audit/safety check. |
| Final answer recovery | Keep | If accepted `answer` is missing, return to the same agent with a simple request to call `answer`. |
| `checklist` tool/extension | Remove | Remove from active tools, prompt, audit validation, and tests. |
| `ChecklistGate` | Remove | No hard procedural checkpoints. |
| Checklist final validation | Remove | `answer` must not be blocked by incomplete checkpoints. |
| `outcome` tool | Remove | Outcome is submitted only through `answer.outcome`. |
| `OutcomeGate` | Remove | No pre-mutation outcome gate. |
| Mutation gate before `write` / `delete` / `mkdir` / `move` | Remove | The agent is responsible via prompt and skills; no hard mutation gate. |
| `outcome-decision-checklist` skill | Keep for later rewrite | Do not make it a hard requirement. Rewrite separately under user supervision. |
| `self-review-gate` skill | Keep for later rewrite | Do not make it depend on checklist. Rewrite separately under user supervision. |
| `load_skill` / skill registry | Keep | Skills stay available but must not act as mandatory procedural blockers. |
| `todo` tool | Keep and align with Codex `update_plan` | Full ordered todo list, statuses `pending` / `in_progress` / `completed`, at most one `in_progress`, no audit-gate meaning. |
| Todo audit validation | Remove as blocker | Todo snapshots may be logged, but todo shape beyond tool schema must not fail the run. |
| Local path rejection in task tools | Keep | Simple namespace protection; no agent burden. |
| Profile rotation / standby failover | Keep | Protection for quota, auth, runtime, and stall failures. |
| `--require-healthy-profiles` | Keep | Avoid expensive runs on unhealthy profiles. |
| Watchdog / stall timeout | Keep | Infrastructure guard. |
| Retry / failover scheduler | Keep | Missing answer first triggers same-agent recovery; failover follows only after failed recovery or provider/profile errors. |
| Trial closure safety | Keep and simplify | Close trial only when accepted `answer` exists and no clear runtime/provider error exists. |
| Session submission blockers | Keep and simplify | Block submit for missing answer, open trial, or provider/runtime failure. |
| Prompt hygiene audit | Remove as blocker | Not part of the new answer-only audit system. |
| Active tools audit | Remove as blocker | Tool exposure is controlled by harness configuration. |
| Session resource/context leak audit | Remove as blocker | Not related to answer-only audit. |
| Smoke tests | Cut to minimum | Keep only minimal coverage: no checklist/outcome tools, prompt without checklist, answer-only audit, final-answer recovery, Codex-like todo shape, and basic session/report path. |

Important constraint: until `outcome-decision-checklist` and `self-review-gate` are rewritten, they must not be required by prompt or audit. Otherwise removing `checklist` would leave impossible skill instructions in the runtime.
