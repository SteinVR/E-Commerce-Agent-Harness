from __future__ import annotations

import unittest

from src.bitgn_proxy.protocol import ProxyFailure, optional_int, require_string
from src.bitgn_proxy import server
from bitgn.vm.ecom.ecom_pb2 import ExecResponse, FindResponse, NodeKind, ReadResponse, WriteResponse


class ProxyProtocolTests(unittest.TestCase):
    def test_require_string_accepts_non_empty_string(self) -> None:
        self.assertEqual(require_string({"path": "/tmp/file"}, "path"), "/tmp/file")

    def test_require_string_rejects_missing_value(self) -> None:
        with self.assertRaises(ProxyFailure):
            require_string({}, "path")

    def test_optional_int_rejects_string(self) -> None:
        with self.assertRaises(ProxyFailure):
            optional_int({"limit": "20"}, "limit")

    def test_error_payload_is_structured(self) -> None:
        error = ProxyFailure("bad input", code="bad_request")
        self.assertEqual(
            error.to_error(),
            {
                "type": "proxy_error",
                "message": "bad input",
                "code": "bad_request",
                "retryable": False,
            },
        )


class FakeEcomRuntime:
    def __init__(self) -> None:
        self.last_request = None

    def read(self, request, timeout_ms: int) -> ReadResponse:
        self.last_request = request
        return ReadResponse(
            path=request.path,
            content_type="text/plain",
            content="line 1",
            sha256="sha-read-1",
            truncated=True,
        )

    def find(self, request, timeout_ms: int) -> FindResponse:
        self.last_request = request
        return FindResponse(paths=["/records/source.json"], truncated=False)

    def exec(self, request, timeout_ms: int) -> ExecResponse:
        self.last_request = request
        return ExecResponse(exit_code=7, stdout="out", stderr="err")

    def write(self, request, timeout_ms: int) -> WriteResponse:
        self.last_request = request
        return WriteResponse(path=request.path)


class EcomProxySchemaTests(unittest.TestCase):
    def make_proxy(self, runtime: FakeEcomRuntime) -> server.BitgnProxy:
        proxy = object.__new__(server.BitgnProxy)
        proxy._timeout_ms = 123
        proxy._ecom_clients = {}
        proxy._ecom = lambda params: runtime  # type: ignore[method-assign]
        return proxy

    def test_ecom_read_returns_typed_metadata(self) -> None:
        runtime = FakeEcomRuntime()
        proxy = self.make_proxy(runtime)

        result = proxy.handle("ecom_read", {"harness_url": "harness://trial", "path": "/records/source.json"})

        self.assertEqual(result["path"], "/records/source.json")
        self.assertEqual(result["content_type"], "text/plain")
        self.assertEqual(result["sha256"], "sha-read-1")
        self.assertEqual(result["truncated"], True)
        self.assertEqual(runtime.last_request.path, "/records/source.json")

    def test_ecom_find_maps_kind_to_node_kind(self) -> None:
        runtime = FakeEcomRuntime()
        proxy = self.make_proxy(runtime)

        result = proxy.handle("ecom_find", {"harness_url": "harness://trial", "root": "/", "kind": "dir"})

        self.assertEqual(result["paths"], ["/records/source.json"])
        self.assertEqual(runtime.last_request.kind, NodeKind.NODE_KIND_DIR)

    def test_ecom_exec_maps_path_args_and_stdin(self) -> None:
        runtime = FakeEcomRuntime()
        proxy = self.make_proxy(runtime)

        result = proxy.handle(
            "ecom_exec",
            {"harness_url": "harness://trial", "path": "/bin/sql", "args": ["--help"], "stdin": "select 1"},
        )

        self.assertEqual(result["exit_code"], 7)
        self.assertEqual(result["stdout"], "out")
        self.assertEqual(result["stderr"], "err")
        self.assertEqual(runtime.last_request.path, "/bin/sql")
        self.assertEqual(list(runtime.last_request.args), ["--help"])
        self.assertEqual(runtime.last_request.stdin, "select 1")

    def test_ecom_write_maps_if_match_sha256(self) -> None:
        runtime = FakeEcomRuntime()
        proxy = self.make_proxy(runtime)

        result = proxy.handle(
            "ecom_write",
            {
                "harness_url": "harness://trial",
                "path": "/records/source.json",
                "content": "{}",
                "if_match_sha256": "sha-read-1",
            },
        )

        self.assertEqual(result["path"], "/records/source.json")
        self.assertEqual(runtime.last_request.if_match_sha256, "sha-read-1")

    def test_old_pcm_methods_are_not_exposed(self) -> None:
        runtime = FakeEcomRuntime()
        proxy = self.make_proxy(runtime)

        response = server.response_for(proxy, {"id": "1", "method": "pcm_read", "params": {"harness_url": "harness://trial"}})

        self.assertEqual(response["ok"], False)
        self.assertEqual(response["error"]["code"], "bad_method")


if __name__ == "__main__":
    unittest.main()
