"""Image tools use the existing single-attempt image-edit adapter.

The worker owns source authorization, quota, persistence and recovery. This
module never fetches a browser URL and never returns a fake transparent image.
"""
import base64
import io
import math
import hashlib
from fastapi import HTTPException
from PIL import Image, ImageChops, ImageFilter
from .providers.http_providers import HttpImageProvider, _is_gpt_image_2_model, _resolve_openai_size
from .providers.retry_policy import call_with_retry_policy
from .schemas import GenerateResponse, GeneratedVersion
from .studio_edit_schemas import ArchivedLayerRepaint, StudioEditRequest, studio_data_bytes, STUDIO_EDIT_MAX_BYTES
from .studio_image_tool_schemas import STUDIO_IMAGE_TOOL_MAX_PIXELS
from .ai_failure import EditSizeEvidence, ImageResponseError


def _image(body: bytes, *, png=False):
    try:
        image = Image.open(io.BytesIO(body))
        width, height = image.size
        if image.format not in (("PNG",) if png else ("PNG", "JPEG", "WEBP")) or getattr(image, "n_frames", 1) != 1 or width * height > STUDIO_IMAGE_TOOL_MAX_PIXELS or min(width, height) < 1 or max(width, height) > 8192:
            raise ValueError("Unsupported static image")
        image.load()
        return image
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as error:
        raise HTTPException(422, "Image tool input is invalid or exceeds limits") from error


def image_tool_provider_size(width: int, height: int, model: str) -> tuple[int, int]:
    # The final file keeps the source pixels. Provider resolution is recorded
    # separately; unsupported source dimensions are fitted without silent claims.
    factor = max(1.0, math.sqrt(655_360 / (width * height)))
    factor = min(factor, math.sqrt(8_294_400 / (width * height)), 3840 / max(width, height))
    w, h = max(16, math.ceil(width * factor / 16) * 16), max(16, math.ceil(height * factor / 16) * 16)
    while w * h > 8_294_400 or max(w, h) > 3840:
        if w >= h: w -= 16
        else: h -= 16
    _resolve_openai_size(w, h, model)
    return w, h


def prepare_studio_image_tool(req: StudioEditRequest, provider):
    if not req.imageTool or not isinstance(provider, HttpImageProvider) or not provider.api_key.strip() or not _is_gpt_image_2_model(provider.model):
        raise HTTPException(422, "Real image tool provider unavailable; no fallback image is generated")
    constraints = req.generation.aiConstraints
    if constraints and constraints.hardBlocks:
        raise HTTPException(422, "Brand policy blocks this image tool")
    source_bytes = studio_data_bytes(req.imageUrl)
    repaint = isinstance(req.imageTool, ArchivedLayerRepaint)
    if repaint and hashlib.sha256(source_bytes).hexdigest() != req.imageTool.sourceSha256:
        raise HTTPException(422, "Archived layer digest differs from the frozen source")
    source = _image(source_bytes, png=repaint)
    if source.size != (req.generation.targets[0].width, req.generation.targets[0].height):
        raise HTTPException(422, "Image tools require the frozen source's actual pixel dimensions")
    mask = None
    if repaint:
        # Pillow exposes 16-bit truecolour PNG as 8-bit RGBA. Do not claim the
        # source alpha stayed exact if decoding would already discard samples.
        if source.mode != "RGBA" or source_bytes[24] != 8 or source.getchannel("A").getbbox() is None:
            raise HTTPException(422, "Archived layer repaint requires a visible 8-bit RGBA PNG")
    elif req.imageTool.mask:
        mask = _image(base64.b64decode(req.imageTool.mask.split(",", 1)[1], validate=True), png=True)
        if mask.size != source.size or ("A" in mask.getbands() and mask.getchannel("A").getextrema() != (255, 255)):
            raise HTTPException(422, "Mask pixels and opaque coverage must match the source")
        gray = mask.convert("L")
        if gray.getextrema()[1] <= 128:
            raise HTTPException(422, "The mask contains no white edit region")
        mask = gray.point(lambda value: 255 if value > 128 else 0)
    try:
        provider_size = image_tool_provider_size(*source.size, provider.model)
    except ValueError as error:
        if repaint:
            raise HTTPException(422, "The image provider does not support this layer frame") from error
        raise
    return source, mask, provider_size


def inward_blend_weights(mask: Image.Image) -> Image.Image:
    """Fade toward the original at internal boundaries, including holes in the selection."""
    left, top, right, bottom = mask.getbbox()
    radius = min(32, max(1, min(right - left, bottom - top) / 16))
    blurred = mask.filter(ImageFilter.GaussianBlur(radius))
    return ImageChops.multiply(mask, blurred)


def _review_frame(mask: Image.Image) -> tuple[int, int, int, int] | None:
    """A single native-resolution crop with context around the whole selection.

    Distributed or large selections need the original composition. No tiling,
    extrapolation at the edge, or second submission on a failed patch.
    """
    left, top, right, bottom = mask.getbbox()
    extent = max(right - left, bottom - top)
    side = min(mask.width, mask.height, 1024, max(512, extent * 2))
    if side < 512 or extent * 3 > side * 2 or side * side == mask.width * mask.height:
        return None
    x = max(0, min(mask.width - side, (left + right - side) // 2))
    y = max(0, min(mask.height - side, (top + bottom - side) // 2))
    return x, y, x + side, y + side


def _png_url(image: Image.Image) -> str:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


def _scoped_edit_prompt(req: StudioEditRequest, instruction: str) -> str:
    generation = req.generation
    parts = [generation.systemPrompt] if generation.systemPrompt else []
    parts.extend(rule.summary for rule in generation.brandRules if rule.status == "CONFIRMED")
    if generation.aiConstraints:
        parts.extend(generation.aiConstraints.promptAdditions)
        parts.extend("Avoid: " + term for term in generation.aiConstraints.negativePrompt)
    parts.append(instruction)
    parts.append(generation.sellingPoint)
    if generation.scene:
        parts.append(generation.scene)
    if generation.textMode == "layered":
        parts.append("Keep editable typography separate. Do not rasterize new text into this layer.")
    return "\n".join(parts)


async def run_studio_image_tool(req: StudioEditRequest, provider, *, brand_constrained=False) -> GenerateResponse:
    source, mask, provider_size = prepare_studio_image_tool(req, provider)
    tool = req.imageTool.operation
    frame = _review_frame(mask) if mask is not None and req.inpaintContext == "review-region" else None
    input_size = source.size
    image_url = req.imageUrl
    if frame:
        patch = source.crop(frame).convert("RGBA")
        input_size = patch.size
        provider_size = image_tool_provider_size(*input_size, provider.model)
        image_url = _png_url(patch)
    if req.inpaintContext and any(a > b for a, b in zip(input_size, provider_size)):
        raise HTTPException(422, "The review region cannot be edited at native resolution")
    payload = {"prompt": req.generation.sellingPoint, "width": provider_size[0], "height": provider_size[1],
               "studioImageTool": tool, "output_format": "png"}
    if tool == "repaint-layer":
        # Some providers implicitly edit transparent backgrounds when they receive no mask.
        # Use an explicit editable region. Source alpha is restored independently on delivery.
        visible = source.getchannel("A").point(lambda a: 255 if a else 0)
        buffer = io.BytesIO()
        visible.save(buffer, format="PNG")
        payload["mask"] = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()
        payload["prompt"] = _scoped_edit_prompt(req, "Edit the requested visible content of this single archived layer. Keep the exact frame and silhouette.")
    elif tool == "remove-background":
        payload["background"] = "transparent"
    else:
        payload["mask"] = _png_url(mask.crop(frame)) if frame else req.imageTool.mask
        if brand_constrained:
            payload["prompt"] = _scoped_edit_prompt(req, "Make the requested change inside the editable mask. Preserve the source composition and everything outside that region.")
    ref = await call_with_retry_policy("never", provider.edit, image_url,
                                      "REMOVE_BACKGROUND" if tool == "remove-background" else "INPAINT", payload)
    # Bounded data response only: no provider-returned URL may initiate SSRF.
    if isinstance(ref, str) and ref.startswith(("http://", "https://")):
        raise ImageResponseError("Image tool returned only an external reference", issue="EDIT_REMOTE_ONLY")
    try:
        result = _image(studio_data_bytes(ref), png=True).convert("RGBA")
    except (HTTPException, ValueError) as error:
        raise ImageResponseError("Image tool returned invalid PNG bytes", issue="EDIT_IMAGE") from error
    provider_output = result.size
    # An edit may return the original frame or the requested aligned provider
    # frame. Use relative tolerance: an absolute one-pixel tolerance would
    # incorrectly admit e.g. a 2x2 square for a 96x64 source.
    def same_aspect(frame):
        w, h = frame
        left, right = result.width * h, result.height * w
        return abs(left - right) * 200 <= max(left, right)
    sizes = EditSizeEvidence(inputWidth=input_size[0], inputHeight=input_size[1],
                             requestedWidth=provider_size[0], requestedHeight=provider_size[1],
                             returnedWidth=result.width, returnedHeight=result.height)
    if not same_aspect(input_size) and not same_aspect(provider_size):
        raise ImageResponseError("Image tool returned a different aspect ratio", issue="EDIT_ASPECT", edit_size=sizes)
    if result.width < min(input_size[0], provider_size[0]) or result.height < min(input_size[1], provider_size[1]):
        raise ImageResponseError("Image tool returned less than the accepted source or provider resolution",
                                 issue="EDIT_RESOLUTION", edit_size=sizes)
    if tool == "remove-background":
        extrema = result.getchannel("A").getextrema()
        if extrema[0] != 0 or extrema[1] <= 0:
            raise ImageResponseError("Background-removal provider did not return a real foreground with transparent pixels")
    if result.size != input_size:
        result = result.resize(input_size, Image.Resampling.LANCZOS)
    if tool == "repaint-layer":
        # A provider's transparent pixels have no usable paint. Keep source colour where
        # it supplied none, and copy the original opacity exactly once (no double blending).
        painted = ImageChops.darker(visible, result.getchannel("A").point(lambda a: 255 if a else 0))
        if painted.getbbox() is None:
            raise ImageResponseError("Layer repaint returned no visible paint within the source layer")
        result = Image.composite(result, source, painted)
        result.putalpha(source.getchannel("A"))
    if tool == "remove-background":
        # Resampling can erase a tiny/very faint foreground; validate the final
        # deliverable too, not only the provider's high-resolution response.
        low, high = result.getchannel("A").getextrema()
        if low != 0 or high <= 0:
            raise ImageResponseError("Background-removal output lost meaningful alpha after normalization")
        # This operation explicitly asks for a cutout of the visible source,
        # not generated/occluded content. Use the provider only for alpha;
        # keep source RGB at native resolution, including fine texture/text.
        # Existing source transparency remains authoritative too.
        alpha = ImageChops.multiply(result.getchannel("A"), source.convert("RGBA").getchannel("A"))
        if alpha.getextrema()[1] <= 0:
            raise ImageResponseError("Background-removal mask has no overlap with visible source pixels")
        result = source.convert("RGBA")
        result.putalpha(alpha)
    if mask is not None:
        # Server compositing preserves every unpainted decoded source pixel,
        # even if a provider edits outside its advertised mask.
        blend = inward_blend_weights(mask) if req.imageTool.maskEdge == "soft" else mask
        if frame:
            blend = blend.crop(frame)
        # An inpaint supplies paint, not an eraser. An empty patch must not
        # punch holes through the source, even inside an approved selection.
        original = patch if frame else source.convert("RGBA")
        if result.getchannel("A").getextrema()[0] < 255:
            paint = result.getchannel("A").point(lambda a: 255 if a else 0)
            blend = ImageChops.multiply(blend, paint)
        result = Image.composite(result, original, blend)
        # Compare all channels after compositing. Mask area is not proof that
        # the provider changed anything inside it, including with a soft edge.
        delta = ImageChops.difference(original, result)
        changed = delta.getchannel("A")
        for channel in ("R", "G", "B"):
            changed = ImageChops.lighter(changed, delta.getchannel(channel))
        changed_count = changed.width * changed.height - changed.histogram()[0]
        if not changed_count:
            raise ImageResponseError("No visible change inside the selection", issue="EDIT_NO_CHANGE")
        if frame:
            canvas = source.convert("RGBA")
            canvas.paste(result, frame)
            result = canvas
    buffer = io.BytesIO(); result.save(buffer, format="PNG"); body = buffer.getvalue()
    if len(body) > STUDIO_EDIT_MAX_BYTES:
        raise HTTPException(422, "Image tool output exceeds the file budget")
    params = {"generationPath": "studio_image_tool", "imageTool": tool,
              "providerWidth": provider_output[0], "providerHeight": provider_output[1],
              "actualWidth": source.width, "actualHeight": source.height,
              "sourceWidth": source.width, "sourceHeight": source.height,
              "scaleX": input_size[0] / provider_output[0], "scaleY": input_size[1] / provider_output[1],
              "maskConvention": "white-edit-black-preserve" if mask is not None else None}
    if tool == "remove-background":
        params.update({"sourcePixelProtection": "rgb-with-provider-alpha", "rgbSource": "SOURCE",
                       "alphaSource": "PROVIDER_TIMES_SOURCE", "alphaWidth": provider_output[0],
                       "alphaHeight": provider_output[1], "independentQuality": "not-reviewed"})
    if tool == "repaint-layer":
        params.update({"sourcePixelProtection": "source-alpha-and-transparent-rgba", "alphaSource": "SOURCE",
                       "sourceSha256": req.imageTool.sourceSha256, "independentQuality": "not-reviewed"})
    if mask is not None:
        params["changedPixelCount"] = changed_count
        if req.inpaintContext:
            params["editFrame"] = {"x": frame[0] if frame else 0, "y": frame[1] if frame else 0, **sizes.model_dump()}
        if req.imageTool.maskEdge:
            params["maskEdge"] = req.imageTool.maskEdge
        histogram = mask.histogram()
        params.update({"sourcePixelProtection": "outside-mask", "protectedPixelCount": histogram[0],
                       "editedPixelCount": histogram[255], "independentQuality": "not-reviewed",
                       "maskSha256": hashlib.sha256(f"{source.width}x{source.height}:".encode() + mask.tobytes()).hexdigest()})
    return GenerateResponse(versions=[GeneratedVersion(imageUrl="data:image/png;base64," + base64.b64encode(body).decode(),
        width=source.width, height=source.height, params=params)])
