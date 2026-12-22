"""Safe internal failure contract mirrored by contracts/ai-failure.ts."""
import logging
import re
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, model_validator

logger = logging.getLogger("brandai.ai.failure")


ImageIssue = Literal["EDIT_PAYLOAD", "EDIT_REMOTE_ONLY", "EDIT_IMAGE", "EDIT_ASPECT", "EDIT_RESOLUTION", "EDIT_NO_CHANGE"]


class AiFailureCore(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: Literal["SOURCE_UNAVAILABLE", "PROVIDER_RATE_LIMITED", "PROVIDER_QUOTA_EXHAUSTED", "PROVIDER_AUTH",
                  "PROVIDER_REQUEST_REJECTED", "PROVIDER_UNAVAILABLE", "PROVIDER_TIMEOUT",
                  "PROVIDER_NETWORK", "PROVIDER_INVALID_RESPONSE", "AI_REQUEST_FAILED"]
    stage: Literal["source", "provider", "response", "unknown"]
    upstreamStatus: int | None = Field(default=None, ge=400, le=599)


class EditSizeEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    inputWidth: int = Field(ge=1, le=8192)
    inputHeight: int = Field(ge=1, le=8192)
    requestedWidth: int = Field(ge=1, le=3840)
    requestedHeight: int = Field(ge=1, le=3840)
    returnedWidth: int = Field(ge=1, le=8192)
    returnedHeight: int = Field(ge=1, le=8192)


class AiFailureInfo(AiFailureCore):
    imageIssue: ImageIssue | None = Field(default=None, exclude_if=lambda value: value is None)
    editSize: EditSizeEvidence | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def check_issue(self):
        if "editSize" in self.model_fields_set and (not self.editSize or self.imageIssue not in ("EDIT_RESOLUTION", "EDIT_ASPECT")):
            raise ValueError("Size evidence requires a dimension failure")
        if "imageIssue" in self.model_fields_set and (
            not self.imageIssue or self.code != "PROVIDER_INVALID_RESPONSE"
            or self.stage != "response" or self.upstreamStatus is not None
        ):
            raise ValueError("Image diagnostics require an unusable image response")
        return self


class AiFailureResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schemaVersion: Literal[1] = 1
    error: AiFailureInfo


class ImageResponseError(ValueError):
    """No usable image after a provider response; carries no provider text."""

    def __init__(self, message: str, *, issue: ImageIssue | None = None, edit_size: EditSizeEvidence | None = None):
        super().__init__(message)
        self.issue = issue
        self.edit_size = edit_size


def provider_quota_exhausted(exc: BaseException) -> bool:
    """Only trust structured provider errors. Never forward their body or message."""
    if not isinstance(exc, httpx.HTTPStatusError) or getattr(exc, "_novart_failure_stage", None) != "provider":
        return False
    response = exc.response
    if response.status_code != 429:
        return False
    try:
        if len(response.content) > 16_384:
            return False
        body = response.json()
    except (ValueError, RecursionError, httpx.ResponseNotRead):
        return False
    error = body.get("error") if isinstance(body, dict) else None
    return isinstance(error, dict) and (
        error.get("code") in ("credit_balance_exhausted", "insufficient_quota")
        or error.get("type") == "insufficient_quota"
    )


def failure_response(exc: Exception, request_id: str | None) -> tuple[int, dict]:
    stage = getattr(exc, "_novart_failure_stage", "unknown")
    if stage not in ("source", "provider", "response"):
        stage = "unknown"
    response = getattr(exc, "response", None)
    status = response.status_code if isinstance(response, httpx.Response) else None
    if status is not None and not 400 <= status <= 599:
        status = None
    code = "AI_REQUEST_FAILED"
    if stage == "source":
        code = "SOURCE_UNAVAILABLE"
    elif isinstance(exc, ImageResponseError):
        stage, code = "response", "PROVIDER_INVALID_RESPONSE"
    elif stage == "provider":
        if status == 429:
            code = "PROVIDER_QUOTA_EXHAUSTED" if provider_quota_exhausted(exc) else "PROVIDER_RATE_LIMITED"
        elif status in (401, 403):
            code = "PROVIDER_AUTH"
        elif status is not None and status < 500:
            code = "PROVIDER_REQUEST_REJECTED"
        elif status is not None:
            code = "PROVIDER_UNAVAILABLE"
        elif isinstance(exc, httpx.TimeoutException):
            code = "PROVIDER_TIMEOUT"
        else:
            code = "PROVIDER_NETWORK"
    issue = exc.issue if isinstance(exc, ImageResponseError) and stage == "response" else None
    size = exc.edit_size if isinstance(exc, ImageResponseError) else None
    info = AiFailureInfo(code=code, stage=stage, upstreamStatus=status, **({"imageIssue": issue} if issue else {}),
                         **({"editSize": size} if size else {}))
    safe_id = request_id if request_id and re.fullmatch(r"s(?:gr|dr|vi|cm)_[a-f0-9]{32}", request_id) else "unavailable"
    # Format these allowlisted values into the message: default log formatters
    # discard `extra`. Never log exception text/body/URL/key/prompt or traceback.
    logger.warning("ai.failure request=%s code=%s stage=%s upstream=%s imageIssue=%s editSize=%s",
                   safe_id, info.code, info.stage, info.upstreamStatus, info.imageIssue, info.editSize)
    return (504 if isinstance(exc, httpx.TimeoutException) else 502), AiFailureResponse(error=info).model_dump()
