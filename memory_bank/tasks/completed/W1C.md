# W1C: Python BitGN Proxy

## Notes

- Added `src/bitgn_proxy/` as a hidden JSONL proxy over BitGN ConnectRPC.
- Supported HarnessService operations: `status`, `get_benchmark`, `start_run`, `get_run`, `submit_run`, `start_playground`, `start_trial`, `get_trial`, `end_trial`.
- Supported PCM operations: `context`, `tree`, `list`, `read`, `search`, `find`, `write`, `delete`, `mkdir`, `move`, `answer`.
- The trial agent never sees a shell command wrapper; TypeScript native tools call the proxy below the tool boundary.

## Verification Log

- `.venv/bin/python -m py_compile src/bitgn_proxy/server.py src/bitgn_proxy/protocol.py` passed.
- `npm run benchmark` successfully queried `bitgn/pac1-dev` and returned 43 tasks from `bitgn/pcm`.

## Outcome

Done. The proxy is now the stable runtime bridge for orchestration and native Pi tools.

## Self-Review

Checked request validation, explicit method dispatch, enum mapping, structured error payloads, and lack of agent-visible CLI exposure.
