import pytest
from pydantic import TypeAdapter, ValidationError

from app.schemas import SolMemoryCommand, SolMemoryEntry, SolMemoryProduct, SolMemorySearch


def test_memory_search_and_human_changes_have_separate_contracts():
    assert SolMemorySearch.model_validate({"query": " ", "category": "构图"}).query == ""
    for invalid in [{"query": ""}, {"query": "主题", "category": None}, {"query": "主题", "userId": "other"}, {"query": "主题", "action": "confirm"}]:
        with pytest.raises(ValidationError):
            SolMemorySearch.model_validate(invalid)
    body = {"action": "revise", "id": "c" * 64, "expectedVersion": 2, "mutationId": "f1658b6f-3e59-4460-ad30-fcf945fe3130", "category": "风格", "note": " 黑白 "}
    adapter = TypeAdapter(SolMemoryCommand)
    assert adapter.validate_python(body).note == "黑白"
    assert adapter.validate_python({"action": "confirm", "scope": "product", "category": "风格",
                                    "note": "黑白", "mutationId": body["mutationId"]}).scope == "product"
    assert SolMemoryProduct.model_validate({"assetId": "selected", "assetSha256": "a" * 64}).assetId == "selected"
    with pytest.raises(ValidationError):
        adapter.validate_python({**body, "expectedVersion": 0})


def test_memory_reference_requires_version_origin_and_a_valid_confirmation_time():
    entry = {"id": "c" * 64, "version": 1, "previousId": None, "scope": "项目经验", "mine": True,
             "category": "构图", "note": "留白", "source": "你在本项目确认", "confirmedAt": "2026-12-02T00:00:00.000Z"}
    assert SolMemoryEntry.model_validate(entry).version == 1
    with pytest.raises(ValidationError):
        SolMemoryEntry.model_validate({**entry, "confirmedAt": "2026-02-31T00:00:00Z"})
    with pytest.raises(ValidationError):
        SolMemoryEntry.model_validate({key: value for key, value in entry.items() if key != "previousId"})
