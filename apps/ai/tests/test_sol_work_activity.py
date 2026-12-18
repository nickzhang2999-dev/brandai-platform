import pytest
from pydantic import ValidationError

from app.schemas import SolCanvasQueueCancel, SolWorkActivity


def test_journal_view_is_bounded_and_has_no_tool_inputs_or_financial_claims():
    item = {"action": "query_objects", "result": "confirmed"}
    view = {"current": "summary", "partial": True, "recent": [item] * 8}
    assert SolWorkActivity.model_validate(view).model_dump() == view
    grouped = {**view, "recent": [dict(item, count=18), dict(item, result="interrupted")]}
    assert SolWorkActivity.model_validate(grouped).model_dump() == grouped
    for count in (None, True, 1, 97, "3"):
        with pytest.raises(ValidationError):
            SolWorkActivity.model_validate({**view, "recent": [dict(item, count=count)]})
    for change in ({"recent": [item] * 9}, {"recent": [dict(item, arguments={})]},
                   {"current": "approve"}, {"partial": "true"}, {"charged": False}):
        with pytest.raises(ValidationError):
            SolWorkActivity.model_validate({**view, **change})


def test_queue_withdrawal_accepts_only_a_bound_canvas_task_and_mutation():
    request = {"action": "cancel-queued-objects", "id": "sco_" + "a" * 64,
               "mutationId": "ba10be48-9b22-4f82-9974-a08774e48b59"}
    assert SolCanvasQueueCancel.model_validate(request).model_dump() == request
    for change in ({"action": "approve-objects"}, {"id": "spb_" + "a" * 64},
                   {"mutationId": "unbound"}, {"force": True}):
        with pytest.raises(ValidationError):
            SolCanvasQueueCancel.model_validate({**request, **change})
