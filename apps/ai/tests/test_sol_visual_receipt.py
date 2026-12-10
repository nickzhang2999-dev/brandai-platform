"""Transport-only fixtures. Every provider response is supplied locally."""
import json

import httpx
import pytest

from app.main import app
from app.providers import resolve_vlm_provider
from app.providers.http_providers import HttpVLMProvider


REQUEST_ID = "svi_" + "4" * 32


@pytest.mark.parametrize("upstream,content,status,expected", [
    (200, '{"results":[],"score":90}', 200, "success"),
    (200, "not JSON", 502, "PROVIDER_INVALID_RESPONSE"),
    (429, "ignored", 502, "PROVIDER_RATE_LIMITED"),
    (None, "ignored", 504, "PROVIDER_TIMEOUT"),
])
def test_receipt_records_one_attempt_and_gateway_or_usage_evidence(client, monkeypatch, upstream, content, status, expected):
    calls = []

    def send(request):
        calls.append(request.headers["X-Client-Request-Id"])
        if upstream is None:
            raise httpx.ReadTimeout("fixture", request=request)
        return httpx.Response(upstream, headers={"X-Request-Id": "gateway-456"}, json={
            "choices": [{"finish_reason": "stop", "message": {"content": content}}],
            "usage": {"prompt_tokens": 7, "completion_tokens": 11, "total_tokens": 18},
        })

    provider = HttpVLMProvider("https://local.invalid/v1", "fixture", transport=httpx.MockTransport(send))
    monkeypatch.setitem(app.dependency_overrides, resolve_vlm_provider, lambda: provider)
    response = client.post("/v1/compliance/check", headers={"X-Novart-Request-Id": REQUEST_ID}, json={
        "imageUrl": "data:image/png;base64,YQ==", "brandRules": [], "termLib": [],
    })
    assert response.status_code == status
    assert calls == [REQUEST_ID]
    if expected == "success":
        assert response.json()["visualCheckPerformed"] is True
        receipt = response.json()["visualProviderReceipt"]
    else:
        assert response.json()["error"]["code"] == expected
        receipt = json.loads(response.headers["X-Novart-Visual-Receipt"])
    assert receipt["requestId"] == REQUEST_ID
    assert receipt["dispatch"] == "attempted"
    if upstream is None:
        assert "upstreamStatus" not in receipt
        assert "gatewayRequestId" not in receipt
    else:
        assert receipt["upstreamStatus"] == upstream
        assert receipt["gatewayRequestId"] == "gateway-456"
    if upstream == 200:
        assert receipt["usage"] == {"inputTokens": 7, "outputTokens": 11, "totalTokens": 18}
    else:
        assert "usage" not in receipt


def test_local_skip_never_gets_promoted_to_a_provider_attempt(client):
    response = client.post("/v1/compliance/check", headers={"X-Novart-Request-Id": REQUEST_ID}, json={
        "imageUrl": "data:image/png;base64,YQ==", "brandRules": [], "termLib": [],
    })
    assert response.status_code == 200
    assert response.json()["visualCheckPerformed"] is False
    assert response.json()["visualProviderReceipt"] == {"requestId": REQUEST_ID, "dispatch": "not_sent"}
