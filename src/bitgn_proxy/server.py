"""Hidden JSONL proxy over BitGN HarnessService and PCM runtime RPCs."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable
from typing import Any

from bitgn.harness_connect import HarnessServiceClientSync
from bitgn.harness_pb2 import (
    EndTrialRequest,
    GetBenchmarkRequest,
    GetRunRequest,
    GetTrialRequest,
    StatusRequest,
    StartPlaygroundRequest,
    StartRunRequest,
    StartTrialRequest,
    SubmitRunRequest,
)
from bitgn.vm.pcm_connect import PcmRuntimeClientSync
from bitgn.vm.pcm_pb2 import (
    AnswerRequest,
    ContextRequest,
    DeleteRequest,
    FindRequest,
    ListRequest,
    MkDirRequest,
    MoveRequest,
    Outcome,
    ReadRequest,
    SearchRequest,
    TreeRequest,
    WriteRequest,
)
from connectrpc.errors import ConnectError
from google.protobuf.json_format import MessageToDict

try:
    from .protocol import (
        ProxyFailure,
        ProxyRequest,
        ProxyResponse,
        optional_bool,
        optional_int,
        optional_string,
        optional_string_list,
        require_string,
    )
except ImportError:
    from protocol import (  # type: ignore[no-redef]
        ProxyFailure,
        ProxyRequest,
        ProxyResponse,
        optional_bool,
        optional_int,
        optional_string,
        optional_string_list,
        require_string,
    )


OUTCOME_BY_NAME: dict[str, int] = {
    "OUTCOME_OK": Outcome.OUTCOME_OK,
    "OUTCOME_DENIED_SECURITY": Outcome.OUTCOME_DENIED_SECURITY,
    "OUTCOME_NONE_CLARIFICATION": Outcome.OUTCOME_NONE_CLARIFICATION,
    "OUTCOME_NONE_UNSUPPORTED": Outcome.OUTCOME_NONE_UNSUPPORTED,
    "OUTCOME_ERR_INTERNAL": Outcome.OUTCOME_ERR_INTERNAL,
}

FIND_TYPE_BY_NAME: dict[str, int] = {
    "all": FindRequest.TYPE_ALL,
    "file": FindRequest.TYPE_FILES,
    "files": FindRequest.TYPE_FILES,
    "f": FindRequest.TYPE_FILES,
    "dir": FindRequest.TYPE_DIRS,
    "dirs": FindRequest.TYPE_DIRS,
    "d": FindRequest.TYPE_DIRS,
}


def proto_dict(message: Any) -> dict[str, Any]:
    """Convert protobuf messages to stable snake_case dictionaries."""

    return MessageToDict(
        message,
        always_print_fields_with_no_presence=True,
        preserving_proto_field_name=True,
        use_integers_for_enums=True,
    )


class BitgnProxy:
    """Small synchronous bridge used by TypeScript custom tools."""

    def __init__(self, host: str, timeout_ms: int) -> None:
        self._harness = HarnessServiceClientSync(host, timeout_ms=timeout_ms)
        self._timeout_ms = timeout_ms
        self._pcm_clients: dict[str, PcmRuntimeClientSync] = {}

    def handle(self, method: str, params: dict[str, Any]) -> Any:
        handlers: dict[str, Callable[[dict[str, Any]], Any]] = {
            "status": self.status,
            "get_benchmark": self.get_benchmark,
            "start_run": self.start_run,
            "get_run": self.get_run,
            "submit_run": self.submit_run,
            "start_playground": self.start_playground,
            "start_trial": self.start_trial,
            "get_trial": self.get_trial,
            "end_trial": self.end_trial,
            "pcm_context": self.pcm_context,
            "pcm_tree": self.pcm_tree,
            "pcm_list": self.pcm_list,
            "pcm_read": self.pcm_read,
            "pcm_search": self.pcm_search,
            "pcm_find": self.pcm_find,
            "pcm_write": self.pcm_write,
            "pcm_delete": self.pcm_delete,
            "pcm_mkdir": self.pcm_mkdir,
            "pcm_move": self.pcm_move,
            "pcm_answer": self.pcm_answer,
        }
        handler = handlers.get(method)
        if handler is None:
            raise ProxyFailure(f"unknown method: {method}", code="bad_method")
        return handler(params)

    def status(self, _params: dict[str, Any]) -> dict[str, Any]:
        return proto_dict(self._harness.status(StatusRequest()))

    def get_benchmark(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._harness.get_benchmark(
            GetBenchmarkRequest(benchmark_id=require_string(params, "benchmark_id"))
        )
        return proto_dict(response)

    def start_run(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._harness.start_run(
            StartRunRequest(
                benchmark_id=require_string(params, "benchmark_id"),
                name=require_string(params, "name"),
                api_key=require_string(params, "api_key"),
            )
        )
        return proto_dict(response)

    def get_run(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._harness.get_run(GetRunRequest(run_id=require_string(params, "run_id")))
        return proto_dict(response)

    def submit_run(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._harness.submit_run(
            SubmitRunRequest(
                run_id=require_string(params, "run_id"),
                force=optional_bool(params, "force", True),
            )
        )
        return proto_dict(response)

    def start_playground(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._harness.start_playground(
            StartPlaygroundRequest(
                benchmark_id=require_string(params, "benchmark_id"),
                task_id=require_string(params, "task_id"),
            )
        )
        return proto_dict(response)

    def start_trial(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._harness.start_trial(
            StartTrialRequest(trial_id=require_string(params, "trial_id"))
        )
        return proto_dict(response)

    def get_trial(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._harness.get_trial(
            GetTrialRequest(
                trial_id=require_string(params, "trial_id"),
                cursor=optional_int(params, "cursor", 0),
            )
        )
        return proto_dict(response)

    def end_trial(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._harness.end_trial(
            EndTrialRequest(trial_id=require_string(params, "trial_id"))
        )
        return proto_dict(response)

    def pcm_context(self, params: dict[str, Any]) -> dict[str, Any]:
        return proto_dict(self._pcm(params).context(ContextRequest(), timeout_ms=self._timeout_ms))

    def pcm_tree(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._pcm(params).tree(
            TreeRequest(
                root=optional_string(params, "root", "/"),
                level=optional_int(params, "level", 2),
            ),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_list(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._pcm(params).list(
            ListRequest(name=optional_string(params, "path", "/")),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_read(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._pcm(params).read(
            ReadRequest(
                path=require_string(params, "path"),
                number=optional_bool(params, "number", False),
                start_line=optional_int(params, "start_line", 0),
                end_line=optional_int(params, "end_line", 0),
            ),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_search(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._pcm(params).search(
            SearchRequest(
                root=optional_string(params, "root", "/"),
                pattern=require_string(params, "pattern"),
                limit=optional_int(params, "limit", 20),
            ),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_find(self, params: dict[str, Any]) -> dict[str, Any]:
        find_type = FIND_TYPE_BY_NAME.get(optional_string(params, "type", "all"))
        if find_type is None:
            raise ProxyFailure("find type must be all, files, or dirs", code="bad_request")
        response = self._pcm(params).find(
            FindRequest(
                root=optional_string(params, "root", "/"),
                name=optional_string(params, "name", ""),
                type=find_type,
                limit=optional_int(params, "limit", 20),
            ),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_write(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._pcm(params).write(
            WriteRequest(
                path=require_string(params, "path"),
                content=require_string(params, "content"),
                start_line=optional_int(params, "start_line", 0),
                end_line=optional_int(params, "end_line", 0),
            ),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_delete(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._pcm(params).delete(
            DeleteRequest(path=require_string(params, "path")),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_mkdir(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._pcm(params).mk_dir(
            MkDirRequest(path=require_string(params, "path")),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_move(self, params: dict[str, Any]) -> dict[str, Any]:
        response = self._pcm(params).move(
            MoveRequest(
                from_name=require_string(params, "from"),
                to_name=require_string(params, "to"),
            ),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def pcm_answer(self, params: dict[str, Any]) -> dict[str, Any]:
        outcome_name = optional_string(params, "outcome", "OUTCOME_OK")
        outcome = OUTCOME_BY_NAME.get(outcome_name)
        if outcome is None:
            raise ProxyFailure(f"unknown outcome: {outcome_name}", code="bad_request")
        response = self._pcm(params).answer(
            AnswerRequest(
                message=require_string(params, "message"),
                outcome=outcome,
                refs=optional_string_list(params, "refs"),
            ),
            timeout_ms=self._timeout_ms,
        )
        return proto_dict(response)

    def _pcm(self, params: dict[str, Any]) -> PcmRuntimeClientSync:
        harness_url = require_string(params, "harness_url")
        client = self._pcm_clients.get(harness_url)
        if client is None:
            client = PcmRuntimeClientSync(harness_url, timeout_ms=self._timeout_ms)
            self._pcm_clients[harness_url] = client
        return client


def response_for(proxy: BitgnProxy, request: ProxyRequest) -> ProxyResponse:
    request_id = str(request.get("id", ""))
    try:
        params = request.get("params", {})
        if not isinstance(params, dict):
            raise ProxyFailure("params must be an object", code="bad_request")
        result = proxy.handle(str(request.get("method", "")), params)
        return {"id": request_id, "ok": True, "result": result}
    except ProxyFailure as exc:
        return {"id": request_id, "ok": False, "error": exc.to_error()}
    except ConnectError as exc:
        return {
            "id": request_id,
            "ok": False,
            "error": {
                "type": "connect_error",
                "message": str(exc),
                "code": getattr(exc, "code", "connect_error").name.lower(),
                "retryable": True,
            },
        }
    except Exception as exc:
        return {
            "id": request_id,
            "ok": False,
            "error": {
                "type": "internal_error",
                "message": str(exc),
                "code": "internal",
                "retryable": False,
            },
        }


def serve(proxy: BitgnProxy) -> int:
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ProxyFailure("request must be an object", code="bad_request")
            response = response_for(proxy, request)  # type: ignore[arg-type]
        except ProxyFailure as exc:
            response = {"id": "", "ok": False, "error": exc.to_error()}
        except json.JSONDecodeError as exc:
            response = {
                "id": "",
                "ok": False,
                "error": {
                    "type": "json_error",
                    "message": exc.msg,
                    "code": "bad_json",
                    "retryable": False,
                },
            }
        sys.stdout.write(json.dumps(response, separators=(",", ":")) + "\n")
        sys.stdout.flush()
    return 0


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="BitGN hidden JSONL proxy")
    parser.add_argument("--host", default="https://api.bitgn.com")
    parser.add_argument("--timeout-ms", type=int, default=120_000)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    return serve(BitgnProxy(host=args.host, timeout_ms=args.timeout_ms))


if __name__ == "__main__":
    raise SystemExit(main())
