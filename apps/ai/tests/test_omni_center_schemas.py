import pytest
from pydantic import ValidationError
from app.schemas import OmniCenter, OmniProbeResult


def test_omni_probe_distinguishes_legacy_search_and_verified_details():
    for status in ("connected", "empty", "failed", "disabled", "search-only", "detail-verified"):
        assert OmniProbeResult(publisher="disabled", methods=status).methods == status
    with pytest.raises(ValidationError):
        OmniProbeResult(publisher="archive", methods="connected", evidence="unauthorized")


def test_probe_permission_does_not_grant_model_access():
    case = dict(
        revision=0,
        policy=dict(receiveEnabled=True, autoSync=False, intervalMinutes=30, allowSearch=True,
                    allowRead=True, allowPlan=False, allowImages=False, independentFallback=True),
        publisher=dict(source="archive", enabled=True, canManage=False, automaticAllowed=False,
                       canSync=False, lastSyncAt=None, lastWithdrawalAt=None, lastReceipt=None),
        methods=dict(configured=False, probeOnly=True), canProbe=True, probe=None, sync=None,
    )
    assert not OmniCenter(**case).methods.configured
    with pytest.raises(ValidationError):
        OmniCenter(**{**case, "methods": {"configured": True, "probeOnly": None}})
    with pytest.raises(ValidationError):
        OmniCenter(**{**case, "policy": {**case["policy"], "allowSearch": False}})
