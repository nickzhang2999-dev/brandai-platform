import json
from email import policy
from email.parser import BytesParser
from hashlib import sha256

import httpx
import pytest

from app.main import app
from app.providers import resolve_image_provider
from app.providers.http_providers import HttpImageProvider
from app.providers.prompt_receipt import capture_sol_prompt, record_image_response_prompt
from .test_multi_image_input import _constraints, _payload, _strict_ref


@pytest.mark.parametrize("with_image", [False, True])
def test_sol_receipt_matches_the_prompt_in_the_completed_http_request(client, monkeypatch, with_image):
    brief = "用窗影引导视线，标题保留在左侧。"
    recorded = []
    png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFmQAAAAASUVORK5CYII="

    def capture(request):
        if with_image:
            assert request.url.path.endswith("/images/edits")
            header = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode()
            body = BytesParser(policy=policy.default).parsebytes(header + request.content)
            part = next(p for p in body.iter_parts() if p.get_param("name", header="content-disposition") == "prompt")
            prompt = part.get_payload(decode=True).decode()
        else:
            assert request.url.path.endswith("/images/generations")
            prompt = json.loads(request.content)["prompt"]
        recorded.append(prompt)
        return httpx.Response(200, json={"data": [{"b64_json": png}]})

    provider = HttpImageProvider("https://api.openai.com/v1", "local-test", "gpt-image-2",
                                 transport=httpx.MockTransport(capture))
    monkeypatch.setitem(app.dependency_overrides, resolve_image_provider, lambda: provider)
    refs = [_strict_ref("data:image/png;base64," + png, note="IMAGE_INPUT")] if with_image else []
    constraints = {**_constraints(refs), "negativePrompt": ["no extra logo"]}
    payload = _payload(sellingPoint=brief, aiConstraints=constraints)
    response = client.post("/v1/generate", json=payload, headers={"X-DF-Sol-Binding": "local-fixture"})
    assert response.status_code == 200, response.text
    params = response.json()["versions"][0]["params"]
    assert len(recorded) == 1 and brief in recorded[0] and "no extra logo" in recorded[0]
    assert params["providerPromptSha256"] == sha256(recorded[0].encode()).hexdigest()
    assert params["providerBriefSha256"] == sha256(brief.encode()).hexdigest()
    assert params["providerBriefVerbatim"] is True
    ordinary = client.post("/v1/generate", json=payload)
    assert ordinary.status_code == 200
    assert "providerPromptSha256" not in ordinary.json()["versions"][0]["params"]


def test_changed_brief_and_separate_receipts():
    with capture_sol_prompt("first draft") as first:
        with capture_sol_prompt("second draft") as second:
            record_image_response_prompt("edited text entirely")
        assert second["providerBriefVerbatim"] is False
        assert not first
        record_image_response_prompt("prefix first draft")
    assert first["providerBriefVerbatim"] is True
    assert first["providerPromptSha256"] != second["providerPromptSha256"]
