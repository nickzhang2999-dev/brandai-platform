"""Fresh planner outputs may vary in presentation, never in required evidence."""
import pytest
from app.studio_layer_plan import compile_layer_plan, LayerPlanRejection
from app.visual_fidelity import aggregate_fidelity


def sample():
    return dict(summary="花瓶和背景独立。", sourceCaption="白墙前有一个浅色陶瓷瓶。",
                groups=[dict(name="墙面", description="左侧背景"), dict(name="花瓶", description="右侧陶瓷瓶")],
                assessment=dict(occlusions=[], preserve=["保留陶瓷纹理"], shadowPolicy="keep-with-subject", shadowEvidence="瓶底有投影"))


def test_count_derived_from_groups_does_not_change_saved_protocol():
    value = sample()
    result = compile_layer_plan({"plan": value}, 2)
    assert result.layerCount == 2 and result.assessment.shadowPolicy == "KEEP_WITH_SUBJECT"
    assert "layerCount" not in value
    assert compile_layer_plan(dict(value, layerCount="2"), 3) == result
    assert compile_layer_plan(dict(value, unsupported=False), 3) == result


@pytest.mark.parametrize(("patch", "code"), [
    (dict(unsupported=True), "UNSPLITTABLE"),
    (dict(approved=True), "PLAN_FORMAT"),
    (dict(layerCount="3"), "GROUP_CONFLICT"),
    (dict(layerCount=True), "GROUP_CONFLICT"),
    (dict(groups=[dict(name="A", description="A"), dict(name="Ａ", description="B")]), "GROUP_CONFLICT"),
    (dict(sourceCaption=""), "EVIDENCE_INVALID"),
    (dict(assessment={}), "EVIDENCE_INVALID"),
    (dict(groups=sample()["groups"] + [dict(name="叶片", description="绿色")]), "OVER_BUDGET"),
])
def test_invalid_evidence_does_not_turn_into_an_executable_plan(patch, code):
    with pytest.raises(LayerPlanRejection) as failure:
        compile_layer_plan({**sample(), **patch}, 2)
    assert failure.value.detail == {"code": code}


def test_cannot_infer_a_hidden_label_as_a_background():
    value = sample()
    value["assessment"]["occlusions"] = [dict(target="Logo", kind="text or logo", evidence="只露出一半",
        action="infer_background", reason="看不到右半部分")]
    with pytest.raises(LayerPlanRejection, match="EVIDENCE_INVALID"):
        compile_layer_plan(value, 3)


@pytest.mark.parametrize("field,value", [("evidence", "符合要求。"), ("observation", "通过"), ("objectRegion","N/A"), ("evidence", "红色")])
def test_unsupported_positive_findings_are_inconclusive(field, value):
    plan = dict(revision="visual-fidelity-guard/1", inputSha256="a"*64,
                constraints=[dict(id="item", target="产品", attribute="颜色", expected="红色", strength="hard", source="user")])
    row = dict(id="item", status="pass", objectRegion="中央", observation="可见红色瓶盖", evidence="盖子为红色，和银色瓶身可区分")
    row[field] = value
    raw = dict(inputSha256="a"*64, outputSha256="b"*64, checks=[row])
    result = aggregate_fidelity(plan, "b"*64, raw, output_read=True)
    assert result["overall"] == "unknown" and result["checks"][0]["status"] == "unknown"
