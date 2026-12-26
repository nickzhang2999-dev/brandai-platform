"""Mirror the server-only Omni center responses. No provider endpoint consumes them."""
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator

Timestamp = Annotated[str, Field(pattern=r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$")]
Count = Annotated[int, Field(ge=0)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class OmniProbeResult(_Strict):
    publisher: Literal["connected", "empty", "failed", "disabled", "archive"]
    methods: Literal["connected", "empty", "failed", "disabled", "search-only", "detail-verified"]


class OmniPolicy(_Strict):
    receiveEnabled: bool
    autoSync: bool
    intervalMinutes: Literal[15, 30, 60, 120]
    allowSearch: bool
    allowRead: bool
    allowPlan: bool
    allowImages: bool
    independentFallback: bool

    @model_validator(mode="after")
    def ordered_permissions(self):
        if (self.allowPlan and not self.allowRead) or (self.allowRead and not self.allowSearch):
            raise ValueError("Invalid method permissions")
        return self


class _Counts(_Strict):
    added: Count
    updated: Count
    removed: Count
    unchanged: Count


class _Publisher(_Strict):
    source: Literal["archive", "publisher", "unconfigured"]
    enabled: bool
    canManage: bool
    automaticAllowed: bool
    canSync: bool
    lastSyncAt: Timestamp | None
    lastWithdrawalAt: Timestamp | None
    lastReceipt: _Counts | None


class _Methods(_Strict):
    configured: bool
    probeOnly: bool = False


class OmniTransferProgress(_Strict):
    stage: Literal["parts", "images"]
    completed: Count
    total: int = Field(gt=0, le=1_000_000)

    @model_validator(mode="after")
    def check_bounds(self):
        if self.completed > self.total or (self.stage == "parts" and self.total > 4096):
            raise ValueError("Invalid verified counts")
        return self


class _Task(_Strict):
    id: str = Field(min_length=1)
    progress: OmniTransferProgress | None = None
    status: Literal["PENDING", "RUNNING", "SUCCEEDED", "FAILED"]
    at: Timestamp
    message: Annotated[str, Field(max_length=160)] | None
    stopReason: Literal["paused", "manual"] | None = None
    publisher: bool | None = None
    methods: bool | None = None

    @model_validator(mode="after")
    def stop_reason_if_present(self):
        if "progress" in self.model_fields_set and self.progress is None:
            raise ValueError("Omit absent progress")
        if "stopReason" in self.model_fields_set and self.stopReason is None:
            raise ValueError("Omit an absent stop reason")
        return self


class OmniCenter(_Strict):
    revision: int = Field(ge=0, le=9007199254740991)
    policy: OmniPolicy
    publisher: _Publisher
    methods: _Methods
    canProbe: bool
    probe: _Task | None
    sync: _Task | None
