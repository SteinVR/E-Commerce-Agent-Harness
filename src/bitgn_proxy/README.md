# bitgn_proxy/

## Script Graph
```text
server.py -> protocol.py
__main__.py -> server.py
```

## Scripts
- `protocol.py` -- typed JSON line request/response helpers and proxy error payloads.
- `server.py` -- hidden BitGN ConnectRPC bridge for HarnessService and ECOM runtime operations.
- `__main__.py` -- module entrypoint for launching the proxy with Python.
