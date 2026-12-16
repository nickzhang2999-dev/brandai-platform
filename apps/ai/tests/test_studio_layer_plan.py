"""Semantic planner behavior with a transport fixture; no real provider calls."""
import base64
import io
import json

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import app
from app.providers import resolve_vlm_provider
from app.providers.http_providers import HttpVLMProvider
from app.providers.mock import MockVLMProvider
from app.studio_layer_plan import LayerPlanRequest, LayerPlanResponse
from app.studio_decomposition_schemas import StudioDecompositionInput
from app.studio_generation_schemas import StudioGenerationInput

def image_ref():
    body = io.BytesIO()
    Image.new("RGBA", (8, 8), (45, 30, 140, 120)).save(body, format="PNG")
    return "data:image/png;base64," + base64.b64encode(body.getvalue()).decode()

def plan(count=3):
    return {"layerCount": count, "summary": "图中主体与装饰可分别编辑。", "sourceCaption": "浅色背景中央是一位人物，左上角有文字，边缘有彩色装饰。",
            "assessment": {"occlusions": [], "preserve": ["保留人物与文字原像素"], "shadowPolicy": "NONE_VISIBLE", "shadowEvidence": "未见明确投影"},
            "groups": [{"name": f"组{i+1}", "description": "实际可见内容"} for i in range(count)]}

@pytest.fixture(autouse=True)
def reset_overrides():
    old = app.dependency_overrides.copy()
    yield
    app.dependency_overrides.clear()
    app.dependency_overrides.update(old)

def configured(result=None, status=200, model="fixture-vision", *, envelope=None):
    calls = []
    def handler(request):
        body = json.loads(request.content)
        calls.append(body)
        assert request.url.path == "/v1/chat/completions"
        if status != 200:
            return httpx.Response(status, json={"error": "fixture provider rejected"})
        if envelope is not None:
            return httpx.Response(200, json=envelope)
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(result if result is not None else plan())}}]})
    provider = HttpVLMProvider("https://fixture.invalid/v1", "fixture-not-a-real-key", model=model, transport=httpx.MockTransport(handler))
    app.dependency_overrides[resolve_vlm_provider] = lambda: provider
    return calls

def post(**extra):
    return TestClient(app).post("/v1/studio/layer-plan", json={"imageUrl": image_ref(), "maxLayers": 10, "providerRetryPolicy": "never", **extra})

def test_uses_actual_image_and_vision_selected_count_once_with_execution_evidence():
    calls = configured(plan(5))
    response = post(intent="人物保持完整")
    assert response.status_code == 200
    assert response.json()["plan"]["layerCount"] == 5
    assert response.json()["usage"]["provider"] == "HttpVLMProvider"
    assert response.json()["revision"] == "semantic-layer-plan-r3"
    assert response.json()["plan"]["sourceCaption"] == plan()["sourceCaption"]
    assert len(calls) == 1
    content = calls[0]["messages"][1]["content"]
    assert content[1]["image_url"]["url"] == image_ref()
    assert "人物保持完整" in content[0]["text"]
    assert "not verified output-layer labels" in content[0]["text"]
    assert "Keep user intent out of sourceCaption" in content[0]["text"]
    assert "merged/flattened" in content[0]["text"]
    assert "Do not guess hidden text" in content[0]["text"]
    assert "Classify occlusion by the hidden content" in content[0]["text"]
    assert "INFER_BACKGROUND" in content[0]["text"]
    assert "Do not assume occluded regions can be recovered" not in content[0]["text"]


@pytest.mark.parametrize("caption", [None, "", " \t\ufeff", 123, "a" * 2001, "😀" * 1001])
def test_r2_requires_a_bounded_caption_and_never_retries_invalid_output(caption):
    calls = configured({**plan(), "sourceCaption": caption})
    assert post().status_code == 422
    assert len(calls) == 1


def test_missing_caption_is_not_repaired_from_user_intent_or_group_names():
    result = plan()
    del result["sourceCaption"]
    calls = configured(result)
    assert post(intent="请把人物与文字分开").status_code == 422
    assert len(calls) == 1


def test_gemini_plan_derives_count_and_uses_single_post():
    candidate = plan(4)
    del candidate["layerCount"]
    calls = configured(candidate, model="gemini-3-flash-preview")
    result = post()
    assert result.status_code == 200 and result.json()["plan"]["layerCount"] == 4
    assert len(calls) == 1 and calls[0]["max_tokens"] == 4096


def completion(text, *, finish="stop", **message):
    return {"choices": [{"finish_reason": finish, "message": {
        "role": "assistant", "content": [{"type": "text", "text": text}], **message}}]}


def test_gemini_layer_plan_accepts_one_completed_text_part_only_for_this_route():
    body = completion(json.dumps(plan()))
    calls = configured(model="gateway/gemini-3-flash-preview", envelope=body)
    result = post()
    assert len(calls) == 1 and calls[0]["max_tokens"] == 4096
    assert result.status_code == 200 and result.json()["plan"] == plan()
    assert "gemini_layer_plan" not in calls[0]
    for model in ("other-model", "gemini-30"):
        calls = configured(model=model, envelope=body)
        assert post().status_code == 502
        assert len(calls) == 1


@pytest.mark.parametrize(("body", "reason"), [
    (completion(json.dumps(plan()), finish="length"), "length"),
    (completion(json.dumps(plan()), finish="content_filter"), "content_filter"),
    (completion(json.dumps(plan()), refusal="private-source"), "non_text"),
    (completion(json.dumps(plan()), tool_calls=[{"id": "private-source"}]), "non_text"),
    (completion(json.dumps(plan()), function_call={"name": "private-source"}), "non_text"),
    (completion(json.dumps(plan()), finish=None), "incomplete"),
    (completion("", content=""), "empty"),
    (completion(json.dumps(plan())) | {"error": {"message": "private-source"}}, "envelope"),
    (completion("", content=[]), "blocks"),
    (completion("", content=[{"type": "text", "text": json.dumps(plan())}, {"type": "text", "text": "x"}]), "blocks"),
    (completion("", content=[{"type": "reasoning", "text": json.dumps(plan())}]), "blocks"),
    (completion("", content=[{"type": "text", "text": json.dumps(plan()), "extra": "private-source"}]), "blocks"),
    (completion("private-source"), "block_json"),
    (completion("[" + json.dumps(plan()) + "]"), "block_json"),
    (completion('{"unsupported":true,"unsupported":false,' + json.dumps(plan())[1:]), "block_json"),
    (completion('{"layerCount":4,' + json.dumps(plan())[1:]), "block_json"),
    ({"choices": []}, "envelope"),
    ({"choices": completion(json.dumps(plan()))["choices"] * 2}, "envelope"),
])
def test_gemini_layer_plan_rejects_ambiguous_or_unfinished_completion_once(body, reason, caplog):
    calls = configured(model="gemini-3-flash-preview", envelope=body)
    response = post(intent="private-source")
    assert response.status_code == 502 and response.json()["error"] == {
        "code": "PROVIDER_INVALID_RESPONSE", "stage": "response", "upstreamStatus": None}
    assert len(calls) == 1 and f"category={reason}" in caplog.text
    assert "private-source" not in response.text + caplog.text


@pytest.mark.parametrize(("patch", "code"), [
    ({"layerCount": 2}, "GROUP_CONFLICT"), ({"sourceCaption": None}, "EVIDENCE_INVALID"),
    ({"assessment": {}}, "EVIDENCE_INVALID"), ({"unsupported": True}, "UNSPLITTABLE"),
])
def test_gemini_single_text_part_still_requires_all_plan_evidence(patch, code):
    calls = configured(model="gemini-3-flash-preview", envelope=completion(json.dumps(plan() | patch)))
    response = post()
    assert response.status_code == 422 and response.json()["detail"] == {"code": code}
    assert len(calls) == 1


def test_model_refusal_separate_from_missing_evidence():
    calls = configured({"unsupported": True})
    result = post()
    assert result.status_code == 422 and result.json() == {"detail": {"code": "UNSPLITTABLE"}}
    assert len(calls) == 1


def test_saved_r1_response_remains_readable_but_cannot_masquerade_as_r2():
    legacy = plan()
    legacy.pop("assessment")
    del legacy["sourceCaption"]
    response = {"revision": "semantic-layer-plan-r1", "plan": legacy,
                "usage": {"provider": "HttpVLMProvider", "model": "fixture", "latencyMs": 1}}
    assert LayerPlanResponse.model_validate(response).plan.model_dump() == legacy
    with pytest.raises(ValueError):
        LayerPlanResponse.model_validate({**response, "revision": "semantic-layer-plan-r2"})
    with pytest.raises(ValueError):
        LayerPlanResponse.model_validate({**response, "plan": plan()})

def test_missing_real_vision_service_fails_without_fixed_count_fallback():
    app.dependency_overrides[resolve_vlm_provider] = lambda: MockVLMProvider()
    assert post().status_code == 503

def test_unsupported_image_groups_fail_before_any_decomposition_request():
    calls = configured({"unsupported": True})
    assert post().status_code == 422
    assert len(calls) == 1

@pytest.mark.parametrize("result", [plan(4), {**plan(3), "layerCount": 2}, {**plan(3), "layerCount": True}])
def test_invalid_or_over_budget_plans_are_never_repaired_to_a_habitual_default(result):
    calls = configured(result)
    assert post(maxLayers=3).status_code == 422
    assert len(calls) == 1

def test_duplicate_semantic_names_are_rejected():
    result = plan()
    result["groups"][1]["name"] = result["groups"][0]["name"]
    configured(result)
    assert post().status_code == 422

def test_vision_paid_post_is_not_retried_even_when_transport_returns_error():
    calls = configured(status=503)
    assert post().status_code == 502
    assert len(calls) == 1

@pytest.mark.parametrize(("model", "effort"), [
    ("gpt-5.6-sol", "low"), ("gpt-5", "low"), ("gpt-5-mini", "low"),
    ("o3", "low"), ("o4-mini", "low"), ("openai/gpt-5.6-sol", "low"),
    ("OpenAI/O4-mini", "low"), ("gpt-6-luna", "none"), ("openai/gpt-6-luna", "none"),
])
def test_reasoning_vision_uses_supported_bounded_parameters_without_fallback(model, effort):
    calls = configured(model=model)
    assert post().status_code == 200
    assert len(calls) == 1
    assert calls[0]["model"] == model
    assert calls[0]["max_completion_tokens"] == 2400
    assert calls[0]["reasoning_effort"] == effort
    assert "max_tokens" not in calls[0] and "temperature" not in calls[0]

@pytest.mark.parametrize("model", ["custom-vision", "openai/gpt-4o", "vendor/gpt-50-vision"])
def test_existing_non_reasoning_provider_parameters_unchanged(model):
    calls = configured(model=model)
    assert post().status_code == 200
    assert calls[0]["max_tokens"] == 2400 and calls[0]["temperature"] == .2
    assert "max_completion_tokens" not in calls[0]

@pytest.mark.parametrize("status,code", [(400,"PROVIDER_REQUEST_REJECTED"),(401,"PROVIDER_AUTH"),(429,"PROVIDER_RATE_LIMITED"),(503,"PROVIDER_UNAVAILABLE")])
def test_planner_preserves_safe_provider_failure_category_without_second_paid_post(status, code):
    calls = configured(status=status, model="gpt-5.6-sol")
    response = post()
    assert response.status_code == 502
    assert response.json()["error"] == {"code":code,"stage":"provider","upstreamStatus":status}
    assert len(calls) == 1

def test_raw_remote_urls_or_corrupt_inlined_bytes_never_reach_the_paid_vision_post():
    calls = configured()
    assert post(imageUrl="https://untrusted.invalid/private.png").status_code == 422
    assert post(imageUrl="data:image/png;base64," + base64.b64encode(b"not image bytes").decode()).status_code == 422
    assert calls == []

def test_request_has_no_retry_downgrade_and_requires_a_budget():
    for patch in ({"providerRetryPolicy": "auto"}, {"maxLayers": 1}, {"maxLayers": 11}, {"maxLayers": True}):
        with pytest.raises(ValueError):
            LayerPlanRequest.model_validate({"imageUrl": image_ref(), "maxLayers": 10, "providerRetryPolicy": "never", **patch})

def test_input_mirrors_auto_selection_and_legacy_manual_scope():
    base = {"projectId": "p", "mutationId": "831a0280-2cf1-41ba-ac94-621053c4a4c6", "sourceShapeId": "shape:a", "assetId": "a", "assetSha256": "a" * 64, "documentRevision": 0}
    assert StudioDecompositionInput.model_validate({**base, "layerMode": "AUTO"}).layerCount is None
    assert StudioDecompositionInput.model_validate({**base, "layerCount": 4}).layerCount == 4
    for patch in ({"layerMode": "AUTO", "layerCount": 4}, {"layerMode": "MANUAL"}, {}):
        with pytest.raises(ValueError):
            StudioDecompositionInput.model_validate({**base, **patch})
    generation = {"projectId": "p", "mutationId": base["mutationId"], "prompt": "tree", "sizeSelection": {"ratioKey": "1:1", "resolutionTier": "1K"}, "workflowRevision": 0, "documentRevision": 0}
    assert StudioGenerationInput.model_validate({**generation, "psdLayerMode": "AUTO"}).psdLayerCount is None
    with pytest.raises(ValueError):
        StudioGenerationInput.model_validate({**generation, "psdLayerMode": "AUTO", "psdLayerCount": 4})
