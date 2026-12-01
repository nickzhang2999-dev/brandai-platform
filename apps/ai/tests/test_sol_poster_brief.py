"""Exercise the complete text route without sending any material off the machine."""
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.providers import resolve_vlm_provider
from app.providers.http_providers import HttpVLMProvider


@pytest.mark.parametrize("fault", ["none", "wrong_product", "tool", "truncated", "extra_copy", "blank", "too_long", "rate_limit"])
@pytest.mark.parametrize("history", [False, True])
def test_selected_product_and_single_attempt(monkeypatch, fault, history):
    calls = []
    payload = {
        "product": "台灯.png", "brand": "本地灯具", "goal": "上新", "audience": "",
        "approvedCopy": "圆形底座", "visualRequirements": "保留深蓝色",
        "rules": ["使用白色标识"], "providerRetryPolicy": "never",
    }

    if history:
        payload.update(referencePlanning=True, referenceDate="2026-11-27", designNotes="参考去年夏季活动。", ruleStrengths=["WEAK"])

    def upstream(request):
        wire = json.loads(request.content)
        calls.append(request.url.path)
        assert wire["max_tokens"] == 320
        assert "tools" not in wire
        parts = wire["messages"][1]["content"]
        assert len(parts) == 1 and parts[0]["type"] == "text"
        facts = json.loads(parts[0]["text"])
        ref = facts.pop("productRef")
        assert facts == {k: v for k, v in payload.items() if k != "providerRetryPolicy"}
        if fault == "rate_limit":
            return httpx.Response(429)
        if history:
            assert "enum" not in wire["response_format"]["json_schema"]["schema"]["properties"]["appearance"]
            assert "WEAK 为可权衡的品牌偏好" in wire["messages"][0]["content"]
        reply = {"productRef": "another" if fault == "wrong_product" else ref,
                 "appearance": "沿光斑的弧线露出台灯轮廓", "scene": "陈列台", "detail": "折页里的灯罩轮廓与真实形态对应"}
        if history:
            reply["search"] = {"kind": "campaign", "query": "夏季", "year": 2025}
        if fault == "extra_copy":
            reply["copy"] = "未经确认的功能"
        if fault == "blank":
            reply["scene"] = "  "
        if fault == "too_long":
            reply["detail"] = "🎨" * 241
        msg = {"content": json.dumps(reply)}
        if fault == "tool":
            msg["tool_calls"] = [{"id": "irrelevant"}]
        return httpx.Response(200, json={
            "choices": [{"message": msg, "finish_reason": "length" if fault == "truncated" else "stop"}],
            "usage": {"total_tokens": 28},
        })

    provider = HttpVLMProvider("https://fixture.invalid/v1", "local-only", model="text-fixture",
                               transport=httpx.MockTransport(upstream))
    monkeypatch.setitem(app.dependency_overrides, resolve_vlm_provider, lambda: provider)
    response = TestClient(app).post("/v1/studio/sol-poster-brief", json=payload)
    assert calls == ["/v1/chat/completions"]
    if fault == "none":
        assert response.status_code == 200
        assert response.json() == {"choices": {"appearance": "沿光斑的弧线露出台灯轮廓", "scene": "陈列台", "detail": "折页里的灯罩轮廓与真实形态对应"},
                                   "model": "text-fixture", "totalTokens": 28,
                                   **({"search": {"kind": "campaign", "query": "夏季", "year": 2025}} if history else {})}
    else:
        assert response.status_code == 502
        assert "choices" not in response.json()


@pytest.mark.parametrize("strengths", [[], ["GUESS"]])
def test_rejects_unmatched_or_invented_strengths(monkeypatch, strengths):
    provider = HttpVLMProvider("https://fixture.invalid/v1", "local-only", model="text-fixture",
                               transport=httpx.MockTransport(lambda _: pytest.fail("invalid snapshot reached the provider")))
    monkeypatch.setitem(app.dependency_overrides, resolve_vlm_provider, lambda: provider)
    response = TestClient(app).post("/v1/studio/sol-poster-brief", json={
        "product": "钢笔", "brand": "本地文具", "goal": "", "audience": "", "approvedCopy": "", "visualRequirements": "",
        "rules": ["保持商品原色"], "ruleStrengths": strengths, "providerRetryPolicy": "never",
    })
    assert response.status_code == 422
