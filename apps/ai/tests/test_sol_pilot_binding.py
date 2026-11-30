import pytest
from fastapi import HTTPException
from starlette.requests import Request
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
