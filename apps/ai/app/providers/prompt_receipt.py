"""Bounded provenance for a successful single-output Sol image HTTP call."""
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from hashlib import sha256


@dataclass
class _Capture:
    brief: str
    fields: dict[str, str | bool] = field(default_factory=dict)


_capture: ContextVar[_Capture | None] = ContextVar("sol_prompt_receipt", default=None)


@contextmanager
def capture_sol_prompt(brief: str) -> Iterator[dict[str, str | bool]]:
    capture = _Capture(brief)
    token = _capture.set(capture)
    try:
        yield capture.fields
    finally:
        _capture.reset(token)


def record_image_response_prompt(prompt: str) -> None:
    capture = _capture.get()
    if capture is not None:
        capture.fields.update(
            providerPromptSha256=sha256(prompt.encode("utf-8")).hexdigest(),
            providerBriefSha256=sha256(capture.brief.encode("utf-8")).hexdigest(),
            providerBriefVerbatim=bool(capture.brief) and capture.brief in prompt,
        )
