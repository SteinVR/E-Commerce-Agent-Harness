"""JSON line protocol types for the hidden BitGN proxy."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, TypedDict


class ProxyRequest(TypedDict):
    id: str
    method: str
    params: dict[str, Any]


class ProxyError(TypedDict, total=False):
    type: str
    message: str
    code: str
    retryable: bool


class ProxyResponse(TypedDict, total=False):
    id: str
    ok: bool
    result: Any
    error: ProxyError


@dataclass(slots=True)
class ProxyFailure(Exception):
    """Structured failure returned to the TypeScript harness."""

    message: str
    code: str = "internal"
    retryable: bool = False

    def to_error(self) -> ProxyError:
        return {
            "type": "proxy_error",
            "message": self.message,
            "code": self.code,
            "retryable": self.retryable,
        }


def require_string(params: dict[str, Any], key: str) -> str:
    value = params.get(key)
    if not isinstance(value, str) or not value:
        raise ProxyFailure(f"missing string parameter: {key}", code="bad_request")
    return value


def optional_string(params: dict[str, Any], key: str, default: str = "") -> str:
    value = params.get(key, default)
    if value is None:
        return default
    if not isinstance(value, str):
        raise ProxyFailure(f"expected string parameter: {key}", code="bad_request")
    return value


def optional_bool(params: dict[str, Any], key: str, default: bool = False) -> bool:
    value = params.get(key, default)
    if not isinstance(value, bool):
        raise ProxyFailure(f"expected boolean parameter: {key}", code="bad_request")
    return value


def optional_int(params: dict[str, Any], key: str, default: int = 0) -> int:
    value = params.get(key, default)
    if not isinstance(value, int):
        raise ProxyFailure(f"expected integer parameter: {key}", code="bad_request")
    return value


def optional_float(params: dict[str, Any], key: str, default: float = 0.0) -> float:
    value = params.get(key, default)
    if not isinstance(value, int | float):
        raise ProxyFailure(f"expected number parameter: {key}", code="bad_request")
    return float(value)


def optional_string_list(params: dict[str, Any], key: str) -> list[str]:
    value = params.get(key, [])
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ProxyFailure(f"expected string array parameter: {key}", code="bad_request")
    return list(value)
