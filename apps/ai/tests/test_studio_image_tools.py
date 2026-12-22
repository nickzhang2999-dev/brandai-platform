"""Actual PNG/mask decoding and adapter requests with isolated HTTP fixtures.
These tests make zero real provider calls and do not establish image quality.
"""
import base64
import io
from email.parser import BytesParser
from email.policy import default
import httpx
import pytest
from PIL import Image
from pydantic import ValidationError
from fastapi import HTTPException
from app.providers.http_providers import HttpImageProvider
from app.providers.mock import MockImageProvider
from app.studio_edit_schemas import StudioEditRequest
from app.studio_image_tool_schemas import StudioImageToolSpec
from app.studio_image_tools import run_studio_image_tool, prepare_studio_image_tool, image_tool_provider_size
from app.ai_failure import ImageResponseError

def data(image):
    output = io.BytesIO(); image.save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()

def request(operation="remove-background", mask=None):
    source = Image.new("RGBA", (96, 64), (18, 31, 64, 255))
    body = {"imageUrl": data(source), "imageTool": {"operation": operation}, "generation": {
        "sceneType": "SOCIAL_POSTER", "sellingPoint": "preserve subject", "scene": "", "brandRules": [],
        "versionCount": 1, "providerRetryPolicy": "never", "targets": [{"key": "source", "label": "Source", "width": 96, "height": 64}],
        "aiConstraints": {"referenceImages": [], "hardBlocks": []}}}
    if mask is not None: body["imageTool"]["mask"] = mask
    return StudioEditRequest.model_validate(body)

def parts(request):
    message = BytesParser(policy=default).parsebytes(b"Content-Type: " + request.headers["content-type"].encode() + b"\r\nMIME-Version: 1.0\r\n\r\n" + request.content)
    return {part.get_param("name", header="content-disposition"): part.get_payload(decode=True) for part in message.iter_parts()}

def provider(image=None, failure=None, calls=None):
    calls = calls if calls is not None else []
    def upstream(req):
        calls.append(req)
        if failure: return httpx.Response(failure, json={"error": "isolated upstream failure"})
        return httpx.Response(200, json={"data": [{"b64_json": data(image).split(",")[1]}]})
    return HttpImageProvider("https://unit-gateway.invalid/v1", "synthetic-fixture-key", "gpt-image-2", transport=httpx.MockTransport(upstream))


@pytest.mark.asyncio
async def test_soft_mask_preserves_protected_hole_and_outer_pixels():
    mask = Image.new("L", (96, 64))
    mask.paste(255, (15, 8, 82, 57))
    mask.paste(0, (55, 27, 65, 37))
    req = request("inpaint", data(mask))
    req.imageTool = StudioImageToolSpec(operation="inpaint", mask=data(mask), maskEdge="soft")
    calls = []
    reply = await run_studio_image_tool(req, provider(Image.new("RGBA", mask.size, "white"), calls=calls))
    version = reply.versions[0]
    result = Image.open(io.BytesIO(base64.b64decode(version.imageUrl.split(",")[1])))
    for pixel, selected in zip(result.getdata(), mask.getdata()):
        if not selected:
            assert pixel == (18, 31, 64, 255)
    assert 18 < result.getpixel((15, 25))[0] < result.getpixel((35, 25))[0] == 255
    assert version.params["maskEdge"] == "soft" and len(calls) == 1
    assert version.params["protectedPixelCount"] == mask.histogram()[0]


@pytest.mark.parametrize("value", [None, "soft"])
def test_cutout_cannot_change_mask_edge(value):
    with pytest.raises(ValidationError):
        StudioImageToolSpec(operation="remove-background", maskEdge=value)

@pytest.mark.asyncio
async def test_transparent_png_uses_existing_single_edit_adapter_and_preserves_file_size():
    output = Image.new("RGBA", (96, 64), (0, 0, 0, 0)); output.paste((22, 88, 155, 255), (20, 10, 70, 55))
    calls = []; response = await run_studio_image_tool(request(), provider(output, calls=calls))
    assert len(calls) == 1
    form = parts(calls[0]); assert form["background"] == b"transparent" and form["output_format"] == b"png" and form["n"] == b"1"
    assert form["image"] == base64.b64decode(request().imageUrl.split(",")[1])
    assert response.versions[0].width == 96 and response.versions[0].height == 64
    decoded = Image.open(io.BytesIO(base64.b64decode(response.versions[0].imageUrl.split(",")[1])))
    assert decoded.mode == "RGBA" and decoded.getchannel("A").getextrema() == (0, 255)


@pytest.mark.asyncio
@pytest.mark.parametrize("dimensions", [(96, 64), (192, 128)])
async def test_cutout_keeps_source_rgb_texture_and_existing_alpha_with_provider_mask_only(dimensions):
    source = Image.new("RGBA", (96, 64))
    for y in range(64):
        for x in range(96):
            source.putpixel((x, y), ((x * 37) % 256, (y * 53) % 256, (x + y) % 256, 0 if x < 8 else 128 if x < 32 else 255))
    req = request().model_copy(update={"imageUrl": data(source)})
    mask_result = Image.new("RGBA", dimensions, (200, 200, 200, 0))
    mask_result.paste((200, 200, 200, 255), (0, 0, dimensions[0] // 2, dimensions[1]))
    calls = []
    response = await run_studio_image_tool(req, provider(mask_result, calls=calls))
    out = Image.open(io.BytesIO(base64.b64decode(response.versions[0].imageUrl.split(",")[1]))).convert("RGBA")
    assert len(calls) == 1
    for y in range(64):
        for x in range(96):
            assert out.getpixel((x, y))[:3] == source.getpixel((x, y))[:3]
            assert out.getpixel((x, y))[3] <= source.getpixel((x, y))[3]
    assert out.getpixel((0, 0))[3] == 0
    assert out.getpixel((20, 20))[3] == 128
    assert out.getpixel((40, 20))[3] == 255
    assert out.getpixel((80, 20))[3] == 0
    params = response.versions[0].params
    assert params["sourcePixelProtection"] == "rgb-with-provider-alpha"
    assert params["rgbSource"] == "SOURCE" and params["independentQuality"] == "not-reviewed"
    assert (params["alphaWidth"], params["alphaHeight"]) == dimensions


@pytest.mark.asyncio
async def test_cutout_rejects_mask_that_cannot_retain_any_visible_source():
    source = Image.new("RGBA", (96, 64), (10, 20, 30, 0)); source.paste((10, 20, 30, 255), (0, 0, 20, 64))
    output = Image.new("RGBA", (96, 64), (100, 100, 100, 0)); output.paste((100, 100, 100, 255), (40, 0, 96, 64))
    with pytest.raises(ImageResponseError, match="no overlap"):
        await run_studio_image_tool(request().model_copy(update={"imageUrl": data(source)}), provider(output))

@pytest.mark.asyncio
@pytest.mark.parametrize("rgba", [(255,255,255,255), (0,0,0,0), (20,40,60,128)])
async def test_opaque_white_and_lost_foreground_are_rejected(rgba):
    calls = []
    with pytest.raises(ImageResponseError):
        await run_studio_image_tool(request(), provider(Image.new("RGBA", (96,64), rgba), calls=calls))
    assert len(calls) == 1

@pytest.mark.asyncio
async def test_inpaint_white_area_changes_black_area_keeps_every_source_pixel():
    mask = Image.new("RGB", (96,64), "black"); mask.paste("white", (20,10,40,30)); calls = []
    response = await run_studio_image_tool(request("inpaint", data(mask)), provider(Image.new("RGBA", (96,64), (200,0,100,255)), calls=calls))
    out = Image.open(io.BytesIO(base64.b64decode(response.versions[0].imageUrl.split(",")[1]))).convert("RGBA")
    for y in range(64):
        for x in range(96):
            assert out.getpixel((x,y)) == ((200,0,100,255) if 20<=x<40 and 10<=y<30 else (18,31,64,255))
    assert response.versions[0].params["protectedPixelCount"] == 96 * 64 - 400
    assert response.versions[0].params["editedPixelCount"] == 400
    assert response.versions[0].params["independentQuality"] == "not-reviewed"
    assert len(response.versions[0].params["maskSha256"]) == 64
    form = parts(calls[0]); converted = Image.open(io.BytesIO(form["mask"])); assert converted.size == (96,64)
    assert converted.getpixel((25,15))[3] == 0 and converted.getpixel((0,0))[3] == 255


def test_sol_inpaint_sends_the_confirmed_rules_and_keeps_pixels_outside_the_mask():
    from app.main import app
    from app.providers import resolve_image_provider
    from fastapi.testclient import TestClient

    source = Image.new("RGBA", (96, 64), (18, 31, 64, 255))
    mask = Image.new("L", source.size, 0)
    mask.paste(255, (20, 10, 40, 30))
    body = layer_request(source)
    body["imageTool"] = {"operation": "inpaint", "mask": data(mask)}
    body["generation"]["sellingPoint"] = "Warm the wall"
    calls = []
    old = app.dependency_overrides.copy()
    app.dependency_overrides[resolve_image_provider] = lambda: provider(
        Image.new("RGBA", (192, 128), "white"), calls=calls
    )
    try:
        response = TestClient(app).post("/v1/studio/edit", json=body, headers={"X-DF-Sol-Binding": "fixture"})
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(old)
    assert response.status_code == 200 and len(calls) == 1
    form = parts(calls[0])
    assert b"Warm the wall" in form["prompt"]
    assert b"Keep the brand colour" in form["prompt"] and b"Keep the logo proportions" in form["prompt"]
    assert b"Avoid: No added watermark" in form["prompt"]
    version = response.json()["versions"][0]
    restored = Image.open(io.BytesIO(base64.b64decode(version["imageUrl"].split(",", 1)[1])))
    assert restored.size == source.size
    assert restored.tobytes() == Image.composite(Image.new("RGBA", source.size, "white"), source, mask).tobytes()
    assert version["params"]["sourcePixelProtection"] == "outside-mask"


@pytest.mark.parametrize("mask", [Image.new("RGB", (95,64), "white"), Image.new("RGB", (96,64), "black"), Image.new("RGBA", (96,64), (255,255,255,0))])
def test_invalid_mask_dimensions_empty_region_or_alpha_fail_before_upstream(mask):
    calls = []
    with pytest.raises(HTTPException): prepare_studio_image_tool(request("inpaint", data(mask)), provider(calls=calls))
    assert calls == []

def test_mock_provider_fails_before_any_fallback():
    with pytest.raises(HTTPException): prepare_studio_image_tool(request(), MockImageProvider())

@pytest.mark.parametrize("value", [{"operation":"inpaint"}, {"operation":"remove-background","mask":"data:image/png;base64,AAAA"}, {"operation":"remove-background","mask":None}, {"operation":"inpaint","mask":"https://unit.invalid/a.png"}])
def test_mirror_rejects_missing_extra_null_and_remote_masks(value):
    with pytest.raises(ValidationError): StudioImageToolSpec.model_validate(value)

@pytest.mark.asyncio
async def test_failed_provider_request_is_not_retried():
    calls=[]
    with pytest.raises(httpx.HTTPStatusError): await run_studio_image_tool(request(), provider(failure=503,calls=calls))
    assert len(calls)==1

@pytest.mark.parametrize("size", [(96,64),(4096,4096),(32,96),(1080,1920)])
def test_provider_size_is_valid_and_distinct_from_final_source_size(size):
    w,h=image_tool_provider_size(*size,"gpt-image-2")
    assert w%16==h%16==0 and 655360<=w*h<=8294400 and max(w,h)<=3840 and max(w,h)/min(w,h)<=3

@pytest.mark.asyncio
@pytest.mark.parametrize("dimensions", [(96,96), (2,2)])
async def test_wrong_aspect_is_rejected_instead_of_stretching_mask_content(dimensions):
    calls = []
    mask = Image.new("L", (96, 64), 255)
    with pytest.raises(ImageResponseError, match="aspect ratio"):
        await run_studio_image_tool(request("inpaint", data(mask)), provider(Image.new("RGBA", dimensions, "green"), calls=calls))
    assert len(calls) == 1

@pytest.mark.asyncio
async def test_matching_ratio_thumbnail_cannot_be_upscaled_into_an_accepted_edit():
    calls = []
    with pytest.raises(ImageResponseError, match="resolution"):
        await run_studio_image_tool(request("inpaint", data(Image.new("L", (96,64), 255))),
                                    provider(Image.new("RGBA", (3,2), "green"), calls=calls))
    assert len(calls) == 1

@pytest.mark.asyncio
@pytest.mark.parametrize("dimensions", [(192,128), image_tool_provider_size(96,64,"gpt-image-2")])
async def test_source_ratio_or_requested_aligned_frame_can_be_normalized(dimensions):
    mask = Image.new("L", (96, 64), 0); mask.paste(255, (20,10,40,30))
    result = await run_studio_image_tool(request("inpaint", data(mask)), provider(Image.new("RGBA", dimensions, (200,0,100,255))))
    out = Image.open(io.BytesIO(base64.b64decode(result.versions[0].imageUrl.split(",")[1])))
    assert out.size == (96,64) and out.getpixel((0,0)) == (18,31,64,255)

@pytest.mark.asyncio
async def test_resampling_cannot_turn_a_tiny_alpha_layer_into_a_successful_empty_cutout():
    out = Image.new("RGBA", (1536,1024), (0,0,0,0)); out.putpixel((700,600),(255,0,0,1))
    with pytest.raises(ImageResponseError, match="after normalization"):
        await run_studio_image_tool(request(), provider(out))

@pytest.mark.parametrize("status,code", [(400,"PROVIDER_REQUEST_REJECTED"),(401,"PROVIDER_AUTH"),(403,"PROVIDER_AUTH"),(429,"PROVIDER_RATE_LIMITED"),(503,"PROVIDER_UNAVAILABLE")])
def test_real_edit_route_preserves_safe_provider_stage_without_retries(status,code,caplog):
    from fastapi.testclient import TestClient
    from app.main import app
    from app.providers import resolve_image_provider
    calls=[]; old=app.dependency_overrides.copy()
    app.dependency_overrides[resolve_image_provider] = lambda: provider(failure=status,calls=calls)
    try:
        response = TestClient(app).post("/v1/studio/edit",json=request().model_dump(exclude_none=True))
        assert response.status_code == 502
        assert response.json()["error"] == {"code":code,"stage":"provider","upstreamStatus":status}
        assert len(calls) == 1
        assert "synthetic-fixture-key" not in response.text + caplog.text
        assert "isolated upstream failure" not in response.text + caplog.text
    finally:
        app.dependency_overrides.clear(); app.dependency_overrides.update(old)

def test_invalid_cutout_bytes_are_an_output_failure_not_invalid_user_input():
    from fastapi.testclient import TestClient
    from app.main import app
    from app.providers import resolve_image_provider
    old=app.dependency_overrides.copy()
    # An opaque provider response is not a true cutout.
    app.dependency_overrides[resolve_image_provider] = lambda: provider(Image.new("RGBA", (96,64), "white"))
    try:
        response=TestClient(app).post("/v1/studio/edit",json=request().model_dump(exclude_none=True))
        assert response.status_code == 502
        assert response.json()["error"]["code"] == "PROVIDER_INVALID_RESPONSE"

    finally:
        app.dependency_overrides.clear(); app.dependency_overrides.update(old)


@pytest.mark.parametrize(("shape", "issue"), [
    ("empty", "EDIT_PAYLOAD"), ("url", "EDIT_REMOTE_ONLY"), ("png", "EDIT_IMAGE"),
    ("ratio", "EDIT_ASPECT"), ("low", "EDIT_RESOLUTION"), ("dual", None),
    ("raw", None), ("wrapped", None), ("data-uri", None), ("dual-uri", None),
    ("corrupt-raw", "EDIT_IMAGE"), ("mislabelled", "EDIT_IMAGE"),
    ("outside-only", "EDIT_NO_CHANGE"), ("transparent", "EDIT_NO_CHANGE"),
    ("ambiguous", "EDIT_PAYLOAD"), ("provider-error", "EDIT_PAYLOAD"),
    ("junk", "EDIT_IMAGE"), ("wrong-media", "EDIT_PAYLOAD"),
])
def test_single_inpaint_response_uses_inline_data_and_reports_only_safe_reasons(shape, issue, caplog):
    from fastapi.testclient import TestClient
    from app.main import app
    from app.providers import resolve_image_provider
    calls = []
    private = "https://unit.invalid/private-path?token=never-record"
    image = Image.new("RGBA", {"ratio": (96, 96), "low": (48, 32)}.get(shape, (96, 64)), "white")
    if shape == "transparent":
        image.paste((255, 255, 255, 0), (21, 9, 43, 35))
    if shape == "outside-only":
        image.paste((18, 31, 64, 255), (21, 9, 43, 35))
    encoded = data(image)
    item = {"b64_json": encoded.split(",")[1]}
    if shape in ("url", "dual", "dual-uri"):
        item["url"] = private
    if shape == "url":
        del item["b64_json"]
    if shape == "png":
        item["b64_json"] = base64.b64encode(b"private-bad-content").decode()
    if shape in ("data-uri", "dual-uri"):
        item["b64_json"] = encoded
    if shape == "wrapped":
        b64 = item["b64_json"]
        item["b64_json"] = "\r\n".join(b64[i:i+76] for i in range(0, len(b64), 76))
    if shape == "junk":
        item["b64_json"] += "!?"
    if shape == "mislabelled":
        item["b64_json"] = encoded.replace("image/png", "image/jpeg")
    def respond(req):
        calls.append((req.method, req.url.path))
        if shape in ("raw", "corrupt-raw", "wrong-media"):
            return httpx.Response(200, headers={"content-type": "text/html" if shape == "wrong-media" else "image/png; charset=binary"},
                                  content=b"private-bad-content" if shape == "corrupt-raw" else base64.b64decode(encoded.split(",")[1]))
        if shape == "ambiguous":
            return httpx.Response(200, json={"data":[item, item]})
        if shape == "provider-error":
            return httpx.Response(200, json={"data":[item], "error":{"message":"private-bad-content"}})
        return httpx.Response(200, json={"data": [] if shape == "empty" else [item]})
    old = app.dependency_overrides.copy()
    app.dependency_overrides[resolve_image_provider] = lambda: HttpImageProvider(
        "https://unit-gateway.invalid/v1", "fake-image-credential", "gpt-image-2", transport=httpx.MockTransport(respond))
    mask = Image.new("L", (96, 64))
    mask.paste(255, (21, 9, 43, 35))
    try:
        res = TestClient(app).post("/v1/studio/edit", json=request("inpaint", data(mask)).model_dump(exclude_none=True))
        assert calls == [("POST", "/v1/images/edits")]
        assert all(secret not in res.text + caplog.text for secret in [private, "fake-image-credential", "private-bad-content"])
        if issue is None:
            assert res.status_code == 200
            body = base64.b64decode(res.json()["versions"][0]["imageUrl"].split(",")[1])
            with Image.open(io.BytesIO(body)) as result:
                assert result.getpixel((21, 9)) == (255, 255, 255, 255)
                assert result.getpixel((20, 9)) == (18, 31, 64, 255)
        else:
            assert res.status_code == 502
            expected = {"code":"PROVIDER_INVALID_RESPONSE","stage":"response","imageIssue":issue,"upstreamStatus":None}
            if shape in ("low","ratio"):
                width,height = image_tool_provider_size(96,64,"gpt-image-2")
                expected["editSize"] = {"inputWidth":96,"inputHeight":64,"requestedWidth":width,"requestedHeight":height,
                                        "returnedWidth":image.width,"returnedHeight":image.height}
            assert res.json()["error"] == expected
            assert issue in caplog.text
    finally:
        app.dependency_overrides.clear(); app.dependency_overrides.update(old)

@pytest.mark.asyncio
@pytest.mark.parametrize("fmt, ext", [("JPEG", "jpg"), ("WEBP", "webp"), ("PNG", "png")])
async def test_inpaint_preserves_source_media_type_and_never_punches_transparent_holes(fmt, ext):
    source = Image.new("RGB", (1280, 720), (50, 90, 150))
    storage = io.BytesIO()
    source.save(storage, format=fmt)
    png = Image.new("RGBA", source.size, "orange")
    png.putpixel((270, 305), (17, 20, 21, 0))
    mask = Image.new("L", source.size)
    mask.paste(255, (245, 261, 278, 541))
    body = request("inpaint", data(mask)).model_dump(exclude_none=True)
    body["generation"]["targets"][0].update(width=1280, height=720)
    media = "image/" + fmt.lower()
    body["imageUrl"] = "data:" + media + ";base64," + base64.b64encode(storage.getvalue()).decode()
    calls = []
    response = await run_studio_image_tool(StudioEditRequest.model_validate(body), provider(png, calls=calls))
    assert len(calls) == 1 and parts(calls[0])["size"] == b"1280x720"
    message = BytesParser(policy=default).parsebytes(b"Content-Type: " + calls[0].headers["content-type"].encode()
                                                   + b"\r\nMIME-Version: 1.0\r\n\r\n" + calls[0].content)
    image_part, = [p for p in message.iter_parts() if p.get_param("name", header="content-disposition") == "image"]
    assert image_part.get_content_type() == media and image_part.get_filename().endswith("." + ext)
    assert image_part.get_payload(decode=True) == storage.getvalue()
    out = Image.open(io.BytesIO(base64.b64decode(response.versions[0].imageUrl.split(",")[1])))
    before = Image.open(io.BytesIO(storage.getvalue())).convert("RGBA")
    assert out.size == source.size
    assert out.getpixel((257, 300)) == (255, 165, 0, 255)
    assert out.getpixel((270, 305)) == before.getpixel((270, 305))
    assert out.getpixel((1279, 300)) == before.getpixel((1279, 300))


def review_request(source, mask):
    body = request("inpaint", data(mask)).model_dump(exclude_none=True)
    body["generation"]["targets"][0].update(width=source.width, height=source.height)
    return StudioEditRequest.model_validate({**body, "imageUrl":data(source), "inpaintContext":"review-region"})


@pytest.mark.asyncio
@pytest.mark.parametrize("box", [(165,239,267,545), (1120,0,1280,90), (0,476,200,720), (475,307,525,338)])
async def test_review_patch_uses_one_native_frame_and_pastes_only_confirmed_pixels(box):
    source = Image.new("RGBA", (1280,720), (8,73,121,255))
    source.putpixel((box[0],box[1]), (2,3,4,255))
    source.putpixel((1279,17), (91,36,47,0))
    mask = Image.new("L", source.size, 0)
    mask.paste(255, box)
    mask.putpixel((box[0]+1,box[1]+1),128)
    calls = []
    png = Image.new("RGBA", (816,816), (244,19,20,255))
    response = await run_studio_image_tool(review_request(source,mask), provider(png, calls=calls))
    assert len(calls)==1
    form = parts(calls[0])
    version, = response.versions
    frame = version.params["editFrame"]
    x,y,side = frame["x"],frame["y"],frame["inputWidth"]
    assert frame["inputHeight"]==side and 512 <= side <= 720
    assert form["size"]==b"816x816" and frame["returnedWidth"]==frame["requestedWidth"]==816
    assert x <= box[0] and y <= box[1] and x+side >= box[2] and y+side >= box[3]
    crop = (x,y,x+side,y+side)
    assert Image.open(io.BytesIO(form["image"])).tobytes()==source.crop(crop).tobytes()
    binary = mask.point(lambda a:255 if a>128 else 0)
    assert Image.open(io.BytesIO(form["mask"])).getchannel("A").tobytes()==binary.crop(crop).point(lambda a:255-a).tobytes()
    out = Image.open(io.BytesIO(base64.b64decode(version.imageUrl.split(",")[1])))
    expected = source.copy()
    expected.paste((244,19,20,255), mask=binary)
    assert out.size==source.size and out.tobytes()==expected.tobytes()
    assert version.params["changedPixelCount"]==binary.histogram()[255]==version.params["editedPixelCount"]


@pytest.mark.asyncio
@pytest.mark.parametrize(("size","issue"), [((511,511),"EDIT_RESOLUTION"), ((512,480),"EDIT_ASPECT"), ((512,512),"EDIT_NO_CHANGE")])
async def test_review_patch_never_reposts_or_enlarges_small_return(size, issue):
    from app.ai_failure import ImageResponseError, failure_response
    source = Image.new("RGB", (1280,720), "red")
    mask = Image.new("L", source.size)
    mask.paste(255, (1,4,42,175))
    calls = []
    with pytest.raises(ImageResponseError) as raised:
        await run_studio_image_tool(review_request(source,mask),provider(Image.new("RGB",size,"red"),calls=calls))
    status,envelope = failure_response(raised.value,None)
    assert status==502 and envelope["error"]["imageIssue"]==issue and len(calls)==1
    if issue!="EDIT_NO_CHANGE":
        assert envelope["error"]["editSize"]=={"inputWidth":512,"inputHeight":512,"requestedWidth":816,"requestedHeight":816,
                                               "returnedWidth":size[0],"returnedHeight":size[1]}


@pytest.mark.asyncio
async def test_distant_review_regions_use_whole_frame_and_distinguish_changed_count():
    source = Image.new("RGBA", (1280,720), "blue")
    mask = Image.new("L", source.size)
    mask.putpixel((0,0),255)
    mask.putpixel((1279,719),255)
    patch = source.copy()
    patch.putpixel((1279,719),(190,0,0,255))
    calls = []
    version, = (await run_studio_image_tool(review_request(source,mask),provider(patch,calls=calls))).versions
    assert len(calls)==1 and parts(calls[0])["size"]==b"1280x720"
    assert version.params["editFrame"]["inputWidth"]==1280
    assert version.params["editedPixelCount"]==2 and version.params["changedPixelCount"]==1


@pytest.mark.parametrize("context", ["review-region", None, "auto"])
def test_region_transport_does_not_accept_non_mask_edits(context):
    with pytest.raises(ValueError):
        StudioEditRequest.model_validate({**request().model_dump(exclude_none=True), "inpaintContext":context})


def layer_request(source):
    from hashlib import sha256
    image_url = data(source)
    digest = sha256(base64.b64decode(image_url.split(",")[1])).hexdigest()
    body = request().model_dump(exclude_none=True)
    body["imageUrl"] = image_url
    body["imageTool"] = {"operation": "repaint-layer", "sourceSha256": digest}
    body["generation"].update(sellingPoint="repaint only this layer in ivory", systemPrompt="Use the frozen studio policy",
                              brandRules=[{"id":"brand","type":"color","strength":"STRONG","status":"CONFIRMED","summary":"Keep the brand colour"}],
                              aiConstraints={"promptAdditions":["Keep the logo proportions"],"negativePrompt":["No added watermark"],"hardBlocks":[]})
    return body


@pytest.mark.asyncio
@pytest.mark.parametrize("reply_mode", ["RGB", "RGBA"])
async def test_layer_only_repaint_protects_every_source_alpha_and_invisible_rgb(reply_mode):
    # Real provider adapter and HTTP route; external I/O is replaced only at the upstream transport.
    from app.main import app
    from app.providers import resolve_image_provider
    source = Image.new("RGBA", (96, 64))
    opacity = [0, 1, 63, 127, 254, 255]
    for x in range(source.width):
        for y in range(source.height):
            source.putpixel((x,y), ((x+17)%256, (y+29)%256, 101, opacity[x % 6]))
    body = layer_request(source)
    reply = Image.new(reply_mode, (192,128), "white")
    calls = []
    app.dependency_overrides[resolve_image_provider] = lambda: provider(reply, calls=calls)
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://loopback") as client:
            response = await client.post("/v1/studio/edit",json=body)
        assert response.status_code == 200, response.text
    finally:
        app.dependency_overrides.pop(resolve_image_provider, None)
    version, = response.json()["versions"]
    out = Image.open(io.BytesIO(base64.b64decode(version["imageUrl"].split(",")[1])))
    assert out.mode == "RGBA" and out.size == source.size
    assert out.getchannel("A").tobytes() == source.getchannel("A").tobytes()
    assert list(out.getdata()) == [(255,255,255,a) if a else (r,g,b,a) for r,g,b,a in source.getdata()]
    assert version["params"]["sourceSha256"] == body["imageTool"]["sourceSha256"]
    assert version["params"]["alphaSource"] == "SOURCE"
    assert version["params"]["independentQuality"] == "not-reviewed"
    assert len(calls) == 1 and calls[0].url.path == "/v1/images/edits"
    form = parts(calls[0])
    assert form["n"] == b"1" and form["image"] == base64.b64decode(body["imageUrl"].split(",")[1])
    mask = Image.open(io.BytesIO(form["mask"])).getchannel("A")
    assert list(mask.getdata()) == [0 if a else 255 for a in source.getchannel("A").getdata()]
    for text in ("ivory","frozen studio policy","brand colour","logo proportions","No added watermark"):
        assert text.encode() in form["prompt"]


@pytest.mark.parametrize("problem", ["digest", "rgb", "invisible", "dimensions", "hard-block"])
def test_invalid_layer_repaint_fails_before_provider(problem):
    mode = "RGB" if problem=="rgb" else "RGBA"
    source = Image.new(mode, (96,64), (10,33,44,0 if problem=="invisible" else 77) if mode=="RGBA" else "green")
    body = layer_request(source)
    if problem == "digest": body["imageTool"]["sourceSha256"] = "0"*64
    if problem == "dimensions": body["generation"]["targets"][0]["width"] = 97
    if problem == "hard-block": body["generation"]["aiConstraints"]["hardBlocks"] = [{"source":"policy","reason":"required overlay"}]
    calls = []
    with pytest.raises(HTTPException) as exc:
        prepare_studio_image_tool(StudioEditRequest.model_validate(body),provider(calls=calls))
    assert exc.value.status_code == 422 and not calls


@pytest.mark.asyncio
async def test_layer_repaint_network_error_never_repeats_a_paid_edit():
    calls = []
    with pytest.raises(httpx.HTTPStatusError):
        await run_studio_image_tool(StudioEditRequest.model_validate(layer_request(Image.new("RGBA",(96,64),"green"))),
                                    provider(failure=503,calls=calls))
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_layer_repaint_copies_source_when_provider_omits_part_of_visible_layer():
    source = Image.new("RGBA", (96, 64), (21, 35, 56, 128))
    result = Image.new("RGBA", source.size, (0, 0, 0, 0))
    req = StudioEditRequest.model_validate(layer_request(source))
    calls = []
    with pytest.raises(ImageResponseError, match="no visible paint"):
        await run_studio_image_tool(req, provider(result, calls=calls))
    assert len(calls) == 1
    result.putpixel((4, 7), (210, 220, 230, 255))
    response = await run_studio_image_tool(req, provider(result))
    restored = Image.open(io.BytesIO(base64.b64decode(response.versions[0].imageUrl.split(",")[1])))
    assert restored.getpixel((4, 7)) == (210, 220, 230, 128)
    assert restored.getpixel((0, 0)) == source.getpixel((0, 0))


def test_layer_repaint_rejects_16_bit_alpha_before_pillow_quantizes_it():
    import hashlib
    import struct
    import zlib
    def chunk(name, content):
        return struct.pack(">I", len(content)) + name + content + struct.pack(">I", zlib.crc32(name + content))
    header = struct.pack(">IIBBBBB", 96, 64, 16, 6, 0, 0, 0)
    pixels = (b"\0" + struct.pack(">HHHH", 20, 4000, 8000, 33000) * 96) * 64
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b"")
    body = layer_request(Image.new("RGBA", (96, 64), "green"))
    body["imageUrl"] = "data:image/png;base64," + base64.b64encode(png).decode()
    body["imageTool"]["sourceSha256"] = hashlib.sha256(png).hexdigest()
    calls = []
    with pytest.raises(HTTPException, match="8-bit RGBA PNG"):
        prepare_studio_image_tool(StudioEditRequest.model_validate(body), provider(calls=calls))
    assert calls == []
