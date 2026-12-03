import base64
import io
import time

import httpx
import pytest
from fastapi import HTTPException
from PIL import Image
from starlette.requests import Request
from app.main import app
from app.providers import http_providers, registry
from app.providers.registry import resolve_image_provider, resolve_vlm_provider


@pytest.mark.parametrize("group,resolve", [("Image", resolve_image_provider), ("Vlm", resolve_vlm_provider)])
@pytest.mark.parametrize("missing", ["Key", "Model", "Base-Url", "Provider"])
def test_incomplete_pilot_never_uses_the_ambient_provider(group, resolve, missing):
    values = {"Key": "test-only", "Model": "trial", "Base-Url": "https://model.invalid/v1", "Provider": "openai"}
    del values[missing]
    headers = {"X-DF-Sol-Binding": group, **{f"X-OV-{group}-{k}": v for k, v in values.items()}}
    request = Request({"type": "http", "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()]})
    with pytest.raises(HTTPException) as error:
        resolve(request)
    assert error.value.status_code == 503


def window_headers(group, deadline):
    model = "gpt-image-2.6-sunburst" if group == "Image" else "gpt-6-luna"
    headers = {
        "X-DF-Sol-Binding": group + ".window",
        f"X-OV-{group}-Key": "fixture-credential",
        f"X-OV-{group}-Model": model,
        f"X-OV-{group}-Base-Url": "https://provider.invalid/v1",
        f"X-OV-{group}-Provider": "openai",
    }
    if deadline is not None:
        headers["X-DF-Sol-Window-Expires"] = str(deadline)
    return headers


@pytest.mark.parametrize("deadline", [None, "not-a-date", "0", "999999999999"])
def test_full_window_requires_a_current_deadline(deadline):
    headers = window_headers("Image", deadline)
    request = Request({"type": "http", "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()]})
    with pytest.raises(HTTPException) as error:
        resolve_image_provider(request)
    assert error.value.status_code == 409
    assert error.value.headers == {"X-DF-Sol-Post": "skipped"}


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["generate", "references", "edit", "vision", "already_dispatched"])
async def test_window_deadline_at_actual_provider_transport(monkeypatch, operation):
    opened = int(time.time())
    expires = opened + 5
    current_time = opened
    monkeypatch.setattr(registry, "time", lambda: current_time)
    monkeypatch.setattr(http_providers.time, "time", lambda: current_time)
    source = io.BytesIO()
    Image.new("RGB", (4, 4), "green").save(source, format="PNG")
    image = "data:image/png;base64," + base64.b64encode(source.getvalue()).decode()
    generation = {"sceneType": "ECOM_MAIN", "sellingPoint": "Reduce the visual clutter", "scene": "",
                  "brandRules": [], "versionCount": 1, "providerRetryPolicy": "never"}
    calls = []

    def upstream(request):
        nonlocal current_time
        calls.append(request.url.path)
        current_time = expires + 1
        return httpx.Response(200, json={"data": [{"url": image}]})

    group = "Vlm" if operation == "vision" else "Image"
    provider = http_providers.HttpVLMProvider if group == "Vlm" else http_providers.HttpImageProvider
    original_client = provider._client

    def fixture_client(self):
        self._transport = httpx.MockTransport(upstream)
        return original_client(self)

    monkeypatch.setattr(provider, "_client", fixture_client)
    url, body = "/v1/generate", generation
    if operation == "vision":
        async def inline(_self, _url, **_kwargs):
            nonlocal current_time
            current_time = expires
            return image

        monkeypatch.setattr(provider, "_inline_image", inline)
        url, body = "/v1/compliance/check", {"imageUrl": image, "brandRules": [], "termLib": []}
    elif operation in ("references", "edit"):
        async def load(_self, _url, **_kwargs):
            nonlocal current_time
            current_time = expires
            return source.getvalue()

        monkeypatch.setattr(provider, "_load_image_bytes", load)
        if operation == "references":
            generation["aiConstraints"] = {"negativePrompt": [], "promptAdditions": [], "hardBlocks": [],
                "referenceImages": [{"url": image, "source": "asset:fixture", "polarity": "positive", "mode": "STRICT"}]}
        else:
            generation["targets"] = [{"key": "square", "label": "Square", "width": 1024, "height": 1024, "resolutionTier": "1K"}]
            url, body = "/v1/studio/edit", {"imageUrl": image, "generation": generation}
    elif operation == "generate":
        original_body = provider._build_body

        def build(self, *args, **kwargs):
            nonlocal current_time
            result = original_body(self, *args, **kwargs)
            current_time = expires
            return result

        monkeypatch.setattr(provider, "_build_body", build)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test") as client:
        result = await client.post(url, json=body, headers=window_headers(group, expires))
    if operation == "already_dispatched":
        assert result.status_code == 200, result.text
        assert calls == ["/v1/images/generations"]
        assert result.json()["versions"][0]["imageUrl"] == image
    else:
        assert result.status_code == 409, result.text
        assert result.headers["X-DF-Sol-Post"] == "skipped"
        assert calls == []
