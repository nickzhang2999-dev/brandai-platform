import httpx
import pytest
from app.ai_failure import failure_response


@pytest.mark.parametrize("stage,expected", [("source","SOURCE_UNAVAILABLE"), ("unknown","AI_REQUEST_FAILED"), ("private-stage","AI_REQUEST_FAILED")])
def test_download_429_is_not_misdiagnosed_as_model_throttling(stage, expected, caplog):
    request=httpx.Request("GET","https://private.invalid/?token=secret")
    exc=httpx.HTTPStatusError("private-token",request=request,response=httpx.Response(429,request=request,text="private-body"))
    exc._novart_failure_stage=stage
    status, body=failure_response(exc,"private-id")
    assert status == 502 and body["error"]["code"] == expected
    assert "private" not in str(body) + caplog.text


def test_only_safe_task_identity_is_logged(caplog):
    exc=httpx.ReadTimeout("private-token")
    exc._novart_failure_stage="provider"
    request_id="sgr_" + "a"*32
    status, body=failure_response(exc, request_id)
    assert status == 504 and body["error"]["code"] == "PROVIDER_TIMEOUT"
    assert request_id in caplog.text and "private" not in caplog.text


@pytest.mark.parametrize("provider_error", [
    {"type": "insufficient_quota", "code": "credit_balance_exhausted"},
    {"code": "insufficient_quota"},
    {"type": "insufficient_quota"},
    {"code": "credit_balance_exhausted"},
])
@pytest.mark.asyncio
async def test_image_generation_quota_refusal_stops_after_one_post(provider_error, caplog):
    from app.providers.http_providers import HttpImageProvider

    posts = []

    def respond(request):
        posts.append(request.method)
        return httpx.Response(429, json={"error": {**provider_error, "message": "private-body"}})

    provider = HttpImageProvider("https://private.invalid/v1", "private-key", model="gpt-image-2.6-sunburst",
                                 transport=httpx.MockTransport(respond))
    with pytest.raises(httpx.HTTPStatusError) as caught:
        await provider.generate("private-prompt", width=1024, height=1024, n=1)
    status, body = failure_response(caught.value, "private-id")
    assert posts == ["POST"]
    assert status == 502
    assert body["error"] == {"code": "PROVIDER_QUOTA_EXHAUSTED", "stage": "provider", "upstreamStatus": 429}
    assert "private" not in str(body) + caplog.text


@pytest.mark.parametrize("stage,content,expected", [
    ("provider", b'{"error":{"message":"insufficient_quota","code":"rate_limit_exceeded"}}', "PROVIDER_RATE_LIMITED"),
    ("provider", b"not-json", "PROVIDER_RATE_LIMITED"),
    ("provider", b'{"error":{"code":"credit_balance_exhausted"}}' + b" " * 16384, "PROVIDER_RATE_LIMITED"),
    ("source", b'{"error":{"code":"credit_balance_exhausted"}}', "SOURCE_UNAVAILABLE"),
    ("unknown", b'{"error":{"code":"credit_balance_exhausted"}}', "AI_REQUEST_FAILED"),
])
def test_only_confirmed_small_provider_envelope_means_exhaustion(stage, content, expected):
    request = httpx.Request("POST", "https://private.invalid/")
    error = httpx.HTTPStatusError("private", request=request, response=httpx.Response(429, request=request, content=content))
    error._novart_failure_stage = stage
    _, body = failure_response(error, None)
    assert body["error"]["code"] == expected
