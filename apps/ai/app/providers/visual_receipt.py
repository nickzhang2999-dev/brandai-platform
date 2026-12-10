"""Metadata for one authorized compliance call, scoped to its request context."""
from contextlib import contextmanager
from contextvars import ContextVar
import re

import httpx

_id = re.compile(r"svi_[0-9a-f]{32}")
_gateway_id = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
_current: ContextVar[dict | None] = ContextVar("sol_visual_receipt", default=None)


@contextmanager
def capture_visual_receipt(request_id: str):
    receipt = {"requestId": request_id, "dispatch": "not_sent"} if _id.fullmatch(request_id) else None
    token = _current.set(receipt)
    try:
        yield receipt
    finally:
        _current.reset(token)


async def correlate_visual_post(request: httpx.Request):
    receipt = _current.get()
    if receipt is None or request.method != "POST" or request.headers.get("X-Client-Request-Id") != receipt["requestId"]:
        return
    receipt["dispatch"] = "attempted"


def visual_post_headers() -> dict[str, str]:
    receipt = _current.get()
    return {"X-Client-Request-Id": receipt["requestId"]} if receipt is not None else {}


async def capture_visual_response(response: httpx.Response):
    receipt = _current.get()
    if receipt is None or response.request.headers.get("X-Client-Request-Id") != receipt["requestId"]:
        return
    receipt["upstreamStatus"] = response.status_code
    request_id = response.headers.get("x-request-id") or response.headers.get("request-id") or response.headers.get("x-gateway-request-id")
    if request_id and _gateway_id.fullmatch(request_id):
        receipt["gatewayRequestId"] = request_id


def capture_visual_usage(data: object):
    receipt = _current.get()
    if receipt is None or not isinstance(data, dict) or not isinstance(data.get("usage"), dict):
        return
    raw_usage = data["usage"]
    usage = {}
    for target, fields in {
        "inputTokens": ("prompt_tokens", "input_tokens"),
        "outputTokens": ("completion_tokens", "output_tokens"),
        "totalTokens": ("total_tokens",),
    }.items():
        for key in fields:
            value = raw_usage.get(key)
            if type(value) is int and 0 <= value <= 2147483647:
                usage[target] = value
                break
    if usage:
        receipt["usage"] = usage
