import { expect, it } from "vitest";
import type { OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { captureDraftSource, carryDraftIds, type DeskTransfer } from "../src/components/owned-canvas/sol-draft-transfer";

const photo: OwnedCanvasItem = { id: "shape:img", kind: "image", assetId: "photo", assetSha256: "c".repeat(64),
  x: 10, y: 0, w: 10, h: 10, rotation: 0, opacity: 1 };
const title: OwnedCanvasItem = { ...photo, id: "shape:title", kind: "text", text: "琥珀", assetId: undefined, assetSha256: undefined };
const items = [photo, title];
const scope = "one-project";
const target = { shapeId: photo.id, assetId: photo.assetId!, assetSha256: photo.assetSha256! };
const carried: DeskTransfer = { scope, mode: "objects", text: "修改瓶身", revision: 6,
  source: captureDraftSource(items, [], true, target) };

it("binds only the explicitly targeted image, never incidental references or previously granted authorization", () => {
  const input = { ...target, permission: "approved", token: "grant", stalePlan: true };
  const source = captureDraftSource(items, [title.id], true, input);
  expect(source).toEqual([{ id: photo.id, kind: "image", assetId: target.assetId, assetSha256: target.assetSha256 }]);
  expect(captureDraftSource(items, [photo.id], true)).toEqual([]);
  expect(captureDraftSource(items, [], true, { ...target, assetId: "a-different-file" })).toEqual([]);
  expect(carryDraftIds(carried, scope, "objects", 6, items, [title.id])).toEqual([photo.id]);
});

it("respects parent locks and hidden frames on capture and again when accepting the handoff", () => {
  for (const state of [{locked:true},{hidden:true}]) {
    const frame: OwnedCanvasItem = {...photo, id:"shape:f", kind:"frame", ...state};
    const locked = [frame, {...photo, frameId:frame.id}];
    expect(captureDraftSource(locked,[],true,target)).toEqual([]);
    expect(captureDraftSource(locked,[photo.id],false)).toEqual([]);
    expect(carryDraftIds(carried,scope,"objects",6,locked,[photo.id])).toEqual([]);
  }
});

it("drops stale, swapped, missing, hidden or cross-project references", () => {
  for (const changed of [[], [{...photo,hidden:true}], [{...photo,locked:true}], [{...photo,assetSha256:"d".repeat(64)}], [{...photo,versionId:"v2"}]]) {
    expect(carryDraftIds(carried, scope, "objects", 6, changed, [])).toEqual([]);
  }
  expect(carryDraftIds(carried, scope, "objects", 7, items, [])).toEqual([]);
  expect(carryDraftIds(carried, "different-project", "objects", 6, items, [])).toEqual([]);
  expect(carryDraftIds(carried, scope, "plan", 6, items, [photo.id])).toEqual([]);
});

it("requires a single selected image before transferring from layout into image or plan modes", () => {
  for (const mode of ["plan", "image", "discuss"] as const) {
    const dest = { ...carried, mode };
    expect(carryDraftIds(dest,scope,mode,6,items,[photo.id])).toEqual([photo.id]);
    expect(carryDraftIds(dest,scope,mode,6,items,[title.id])).toEqual([]);
    expect(carryDraftIds({ ...dest, source:captureDraftSource(items,[photo.id,title.id],false) },scope,mode,6,items,[photo.id])).toEqual([]);
    expect(carryDraftIds({ ...dest, source:captureDraftSource(items,[title.id],false) },scope,mode,6,items,[title.id])).toEqual([]);
  }
});
