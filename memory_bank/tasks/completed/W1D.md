# W1D: Native Trial Tools And Todo

## Notes

- Added native Pi tools: `context`, `tree`, `list`, `read`, `search`, `find`, `write`, `delete`, `mkdir`, `move`, `answer`.
- Added a `todo` tool for internal task planning without remote file mutation.
- Pi session allowlist exposes native tools plus todo only; `bash`, `edit`, `grep`, and `ls` are not active.
- Audit validation now flags forbidden tool exposure and local workspace paths passed through native remote tools.
- Todo status schema accepts common aliases (`done`, `complete`) and normalizes them to `completed`.

## Verification Log

- `npm run typecheck` passed.
- `npm run test:smoke` passed.
- Live t01 playground audit initially had `answered=true`, `audit=ok`, and no forbidden active tool.
- Audit inspection found one behavior issue: the agent attempted to read a local verification skill path through remote `read`; the tool guard and audit validator were tightened to catch and correct this pattern.
- Re-running the stricter audit validator on that old t01 audit now flags the expected `P2 local_path_as_remote` finding.

## Outcome

Done. Native BitGN tools and todo are implemented and isolated from local shell/file task access.

## Self-Review

Checked TypeBox schemas, answer termination, tool result logging, local-path guardrails, and todo error handling. Fixed the todo status alias schema mismatch found during final self-review.
