import { describe, expect, it } from "vitest";
import type { StudioConversationDraftInput, StudioConversationReference } from "@brandai/contracts";
import type { OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { parseStudioConversationIntent } from "../src/lib/studio-conversation-intent";
import { imageEditDraft, imageEditTarget, isImageEditRequest } from "../src/components/owned-canvas/sol-image-handoff";

const text = "背景换成公路，参考越野车的宣传海报。车身颜色不好看 换一个";
const car: OwnedCanvasItem = { id: "shape:car", kind: "image", imageNumber: 1, x: 0, y: 0, w: 200, h: 200,
  rotation: 0, opacity: 1, assetId: "asset-car", assetSha256: "a".repeat(64) };
const other: OwnedCanvasItem = { ...car, id: "shape:bike", imageNumber: 2, assetId: "asset-bike", assetSha256: "b".repeat(64) };
const reference: StudioConversationReference = { referenceId: car.id, shapeId: car.id, name: "图片1", assetId: car.assetId!,
  assetSha256: car.assetSha256!, width: 1024, height: 1024, purpose: "REFERENCE" };
const empty: Omit<StudioConversationDraftInput, "revision"> = {
  text: "", references: [], quickEditTargetId: null, sizeSelection: { ratioKey: "1:1", resolutionTier: "1K" },
};

describe("Agent to image draft", () => {
  it.each([text, "车身颜色不好看 换一个", "把照片里的背景替换成山间小路", "把瓶身改成青绿色", "保留产品，去掉背景",
    "replace the photo background with a field"])("offers a draft for an explicit image change: %s", message => {
    expect(isImageEditRequest(message)).toBe(true);
  });
  it.each(["把背景矩形换成灰色", "圆形颜色换成蓝色", "画框背景改成红色", "把标题颜色换成蓝色", "把背景图向右移动 20 px",
    "背景改成画面一半大小", "你觉得背景换成海边合适不", "让图片居中，保持尺寸不变",
    "不要换背景，只移动标题", "只给建议，车身颜色换成红色", "帮我分析怎么换背景", "换背景会好看吗？", "把标题改成“更换背景”",
    "生成一张新海报，背景换成城市", "Do not replace the background."])("keeps canvas and advice in the Agent: %s", message => {
    expect(isImageEditRequest(message)).toBe(false);
  });
  it("resolves a unique usable original without selection, respecting ancestor and layer restrictions", () => {
    const frame: OwnedCanvasItem = { ...other, kind: "frame", locked: true };
    expect(imageEditTarget([car, frame, { ...other, id: "shape:in-frame", frameId: frame.id }], [])).toBe(car);
    for (const invalid of [{ locked: true }, { hidden: true }, { assetId: undefined }, { assetSha256: undefined },
      { assetId: "sdl_a" }, { frameId: "shape:missing" }]) {
      expect(imageEditTarget([{ ...other, ...invalid }], [])).toBeUndefined();
      expect(imageEditTarget([car, { ...other, ...invalid }], [other.id])).toBeUndefined();
    }
  });
  it("never guesses among images, disagreed selections, stale references or unrelated objects", () => {
    const items = [car, other, { ...car, id: "shape:title", kind: "text" as const }];
    expect(imageEditTarget(items, [])).toBeUndefined();
    expect(imageEditTarget(items, [], [other.id])).toBe(other);
    expect(imageEditTarget(items, [car.id], [])).toBe(car);
    expect(imageEditTarget(items, [car.id], [other.id])).toBeUndefined();
    expect(imageEditTarget(items, [], [car.id, other.id])).toBeUndefined();
    expect(imageEditTarget(items, ["shape:title"])).toBeUndefined();
    expect(imageEditTarget([car], [other.id])).toBeUndefined();
  });
  it("stages the original request and a single explicit edit target without mutating either input", () => {
    const { draft } = imageEditDraft(empty, reference, text, null);
    expect(draft).toEqual({ ...empty, text, references: [reference], quickEditTargetId: car.id });
    const intent = parseStudioConversationIntent({ ...draft, mutationId: "00000000-0000-4000-8000-000000000000",
      documentRevision: 0, workflowRevision: 0 });
    expect(intent).toMatchObject({ action: "modify", targetReferenceId: car.id, sizeSource: "target" });
    expect(imageEditDraft(draft, reference, text, car.id).draft).toEqual(draft);
    expect(empty.references).toHaveLength(0);
    expect(empty.text).toBe("");
  });
  it("blocks conflicting text, versions, strict references and truncation before staging any part", () => {
    const old = { ...empty, text: "保留我的项目草稿" };
    expect(() => imageEditDraft(old, reference, text, null)).toThrow(/已有其他草稿/);
    expect(old.text).toBe("保留我的项目草稿");
    for (const change of [{ shapeId: other.id }, { assetId: other.assetId! }, { assetSha256: other.assetSha256! },
      { versionId: "older" }, { purpose: "EXACT" as const }]) {
      expect(() => imageEditDraft({ ...empty, references: [{ ...reference, ...change }] }, reference, text, null)).toThrow();
    }
    expect(() => imageEditDraft(empty, reference, "改".repeat(4001), null)).toThrow(/4000/);
    expect(() => imageEditDraft(empty, reference, "把图片 2 的背景换成公路", null)).toThrow(/图片编号/);
    expect(() => imageEditDraft(empty, reference, "图片＃２改成蓝色", null)).toThrow(/图片编号/);
    expect(imageEditDraft(empty, reference, "图片1背景改成山路，图片 1024 × 1024", null).draft.quickEditTargetId).toBe(car.id);
  });
});
