from __future__ import annotations

import unittest

from src.bitgn_proxy.protocol import ProxyFailure, optional_int, require_string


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


if __name__ == "__main__":
    unittest.main()
