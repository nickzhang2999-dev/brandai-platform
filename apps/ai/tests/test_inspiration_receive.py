import pytest
from pydantic import ValidationError
from app.inspiration_schemas import InspirationReceiveStatus, InspirationChatState, InspirationChatReceipt


def test_only_scoped_receipt_fields_and_bounded_transfer_counts():
    key = "c78bfd95-d837-47de-a13c-aae41b32ea3f"
    row = dict(requestId=key, id="task", conversationId=key)
    assert InspirationChatReceipt(**row).model_dump() == row
    for bad in (dict(id="../task"), dict(requestId="old"), dict(conversationId=None), dict(answer="hidden")):
        with pytest.raises(ValidationError):
            InspirationChatReceipt(**{**row, **bad})
    value = receipt()
    progress = dict(stage="parts", completed=3, total=256)
    value["task"]["progress"] = progress
    assert InspirationReceiveStatus(**value).task.progress.model_dump() == progress
    for bad in (None, dict(total=4097), dict(total=0), dict(completed=257), dict(completed=0.1),
                dict(stage="active"), dict(source="hidden"), dict(completed=False)):
        value["task"]["progress"] = None if bad is None else {**progress, **bad}
        with pytest.raises(ValidationError):
            InspirationReceiveStatus(**value)


def receipt():
    return dict(enabled=True, configured=True, mode='manual', canReceive=True, task=dict(
        id='task', status='RUNNING', error=None, createdAt='2026-11-02T06:00:00Z',
        updatedAt='2026-11-02T06:00:01Z', expiresAt='2026-11-02T06:06:00Z'))


def test_receive_state_preserves_nullable_task_and_legacy_expiry():
    assert InspirationReceiveStatus(**receipt()).task.status == 'RUNNING'
    assert InspirationReceiveStatus(**receipt()).canInitializeSharedLibrary is False
    value = receipt()
    value['task']['expiresAt'] = None
    assert InspirationReceiveStatus(**value).task.expiresAt is None
    value['task'] = None
    assert InspirationReceiveStatus(**value).task is None
    assert InspirationReceiveStatus(**value, canInitializeSharedLibrary=True).canInitializeSharedLibrary is True


def test_receive_receipt_is_counts_only_and_quota_is_optional():
    value = receipt()
    value.update(source='archive', chatQuota=dict(userLimit=5, userRemaining=1, tenantLimit=10,
                                                tenantRemaining=3, resetAt='2026-11-03T00:00:00Z'))
    value['task'].update(status='SUCCEEDED', receipt=dict(source='archive', fromReleaseId=None,
                         toReleaseId='current', added=5, updated=0, unchanged=0, removed=0,
                         newImages=None, initializedImages=None))
    parsed = InspirationReceiveStatus(**value)
    assert parsed.task.receipt.added == 5 and parsed.chatQuota.tenantRemaining == 3
    value['task']['receipt']['raw'] = 'forbidden'
    with pytest.raises(ValidationError):
        InspirationReceiveStatus(**value)


def test_answer_outcome_is_independent_of_completion():
    row = dict(id='test', conversationId='test', status='SUCCEEDED', question='test', answer='test',
               error=None, citations=[], createdAt='2026-11-02T06:00:00Z')
    assert InspirationChatState(**row, outcome='no_match').outcome == 'no_match'
    with pytest.raises(ValidationError):
        InspirationChatState(**row, outcome='success')


@pytest.mark.parametrize('field,value', [
    ('mode', 'bad'), ('task', {}), ('task', {'status': 'UNKNOWN'}),
    ('source', None), ('source', 'http'), ('chatQuota', None),
    ('canInitializeSharedLibrary', None), ('canInitializeSharedLibrary', 'true'),
])
def test_invalid_receive_contract(field, value):
    with pytest.raises(ValidationError):
        InspirationReceiveStatus(**{**receipt(), field: value})


@pytest.mark.parametrize('value', ['yesterday', '2026-02-30T06:00:00Z', '2026-11-02T06:00:00+08:00', None])
def test_required_task_timestamps_are_valid_utc(value):
    data = receipt()
    data['task']['createdAt'] = value
    with pytest.raises(ValidationError):
        InspirationReceiveStatus(**data)
