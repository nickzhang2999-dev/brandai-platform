import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { SolCanvasPreview } from "@brandai/contracts";
import { compareSolProofs } from "../src/components/owned-canvas/sol-proof-scenes";
import { decodeOwnedCanvas, encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { OwnedCanvasHistory } from "../src/lib/owned-canvas-engine/history";
import { emptyOwnedDocument, type OwnedCanvasDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { previewSolObjects, solObjectReadback } from "../src/lib/sol-object-harness";

const frame: OwnedCanvasItem = { id: "shape:frame", kind: "frame", x: 2956, y: 100, w: 1000, h: 900, rotation: 0, opacity: 1 };
const image: OwnedCanvasItem = { id: "shape:photo", kind: "image", url: "/asset", frameId: frame.id,
  x: 2996, y: 340, w: 400, h: 400, rotation: 0, opacity: 1 };
const doc = { ...emptyOwnedDocument(), items: [frame, image] };
const layout = { id: image.id, action: "frame-layout", left: .56, top: .2667, width: .4 } as const;
const draft = { message: "按已确认的构图经验调整配图的位置，保留其他对象和源素材。" };
const roundTrip = async (source: OwnedCanvasDocument) => decodeOwnedCanvas(await encodeOwnedCanvas(source));

function propose(source: OwnedCanvasDocument, ops: unknown, context?: { message: string; prior?: string }) {
  const plan = previewSolObjects(source, ops, undefined, context);
  if (!plan.ok) throw new Error(plan.code);
  const before = solObjectReadback(source, plan.affected), after = solObjectReadback(plan.document, plan.affected);
  const receipt = SolCanvasPreview.parse(JSON.parse(JSON.stringify({ previewId: randomUUID(), operations: plan.operations,
    changes: before.map((object, i) => ({ before: object, after: after[i] })) })));
  return { plan, receipt };
}

it("keeps the exact non-moving axis through a fresh proposal, checkpoint replay, readback and undo", async () => {
  const source = await roundTrip(doc);
  const ops = [{ ...layout }];
  const { plan, receipt } = propose(source, ops, draft);
  const expected = { ...source.items[1]!, x: 3516 };
  expect(plan.affected).toEqual([image.id]);
  expect(receipt.operations).toEqual([{action:"move",id:image.id,dx:520,dy:0}]);
  expect(plan.document.items).toStrictEqual([source.items[0], expected]);
  expect(ops).toEqual([layout]);
  expect(receipt.changes[0]!.after).toMatchObject({ x: 3516, y: 340, width: 400, height: 400 });
  const recovered = { ...receipt, previewId: randomUUID() };
  expect(compareSolProofs(source, recovered)?.after.items).toStrictEqual(plan.document.items);
  const replay = propose(source, recovered.operations);
  expect(replay.receipt.changes).toStrictEqual(receipt.changes);
  const saved = await roundTrip(replay.plan.document);
  expect(saved.items).toStrictEqual(plan.document.items);
  const history = new OwnedCanvasHistory();
  expect(history.record(source, saved)).toBe(true);
  const undone = history.undo(saved)!;
  expect(undone.items).toStrictEqual(source.items);
  expect(history.redo(undone)?.items).toStrictEqual(saved.items);

  // A previously issued checkpoint with the SAME input has a different literal result.
  const old = propose(source, [layout]);
  expect(old.receipt.changes[0]!.after.y).toBe(340.03);
  expect(compareSolProofs(source, { ...old.receipt, previewId: randomUUID() })?.after.items[1]?.y).toBe(340.03);
  expect(compareSolProofs(source, { ...receipt, operations: old.receipt.operations })).toBeUndefined();
  expect(compareSolProofs(source, { ...old.receipt, operations: receipt.operations })).toBeUndefined();
});

it("uses each step's live frame and preserves both size components, including fractional aspect ratios", () => {
  const parent = { ...frame, x: -230.75, w: 900 };
  const item = { ...image, x: 9.25, w: 320, h: 223.7 };
  const source = { ...doc, items: [parent, item] };
  const batch = [{ action: "move", id: parent.id, dx: 3, dy: 7 },
    { ...layout, left: .26667, top: .5, width: .3556 }];
  const plan = previewSolObjects(source, batch, { ids: [item.id], keepSize: true }, draft);
  if (!plan.ok) throw new Error(plan.code);
  expect(plan.document.items[1]).toStrictEqual({ ...item, x: 12.25, y: 557 });
  expect(propose(source, plan.operations).plan.document.items).toStrictEqual(plan.document.items);
  const resize = propose(doc, [{ ...layout, width: .32 }], draft);
  expect(resize.plan.document.items[1]).toStrictEqual({ ...image, x: 3516, w: 320, h: 320 });
  expect(propose(doc, resize.receipt.operations).plan.document.items).toStrictEqual(resize.plan.document.items);
  // Keeping the size does not lock either axis.
  const diagonal = previewSolObjects(doc, [{ ...layout, top: .34 }], { ids: [image.id], keepSize: true }, draft);
  expect(diagonal).toMatchObject({ ok: true, document: { items: [frame, { ...image, x: 3516, y: 406 }] } });
});

it("replays native operations when the full fraction still changes the last bit, without expanding the batch limit", () => {
  const item = { ...image, y: 552.37 };
  const source = { ...doc, items: [frame, item] };
  const place = { ...layout, top: .5026, width: .32 };
  expect(frame.y + frame.h * ((item.y - frame.y) / frame.h)).not.toBe(item.y);
  const { plan, receipt } = propose(source, [place], draft);
  expect(plan.document.items[1]).toStrictEqual({ ...item, x: 3516, w: 320, h: 320 });
  expect(receipt.operations.map(op => op.action)).toEqual(["move", "resize"]);
  expect(propose(source, receipt.operations).plan.document.items).toStrictEqual(plan.document.items);
  const full = [place, ...Array(23).fill({ id: item.id, action: "opacity", value: .9 })];
  expect(previewSolObjects(source, full, undefined, draft)).toMatchObject({ ok: false, code: "invalid_parameters" });
  expect(source.items[1]).toStrictEqual(item);
});

it("keeps explicit micro-adjustments and ratios that do not reproduce the current rounded component", () => {
  const nudge = { id: image.id, action: "move", dx: 0, dy: .03 };
  const small = { id: image.id, action: "resize", width: 400.03, height: 399.97 };
  expect(propose(doc, [layout, nudge, small], draft).plan.document.items[1])
    .toStrictEqual({ ...image, x: 3516, y: 340.03, w: 400.03, h: 399.97 });
  expect(propose(doc, [{ ...layout, left: .04 }], draft).plan.document.items[1]?.y).toBe(340.03);
  for (const context of [{ message: "左距 56%，上距 26.67%" }, { message: "向右移，往下移 0.03 像素" },
    { message: "按刚才的要求", prior: "左距 56%，上距 0.2667" }]) {
    expect(propose(doc, [layout], context).plan.document.items[1]?.y).toBe(340.03);
  }
  for (const top of [.2666, .266701, .267, .25]) {
    const raw = [{ ...layout, top }];
    expect(propose(doc, raw, draft).plan.document.items).toStrictEqual(propose(doc, raw).plan.document.items);
  }
  expect(propose(doc, [layout], { message: "向右移 520 像素，其他不变" }).plan.document.items[1]?.y).toBe(340);
});

it("still enforces target, geometry, protection and frame bounds before and after resolving ratios", () => {
  const test = (source: OwnedCanvasDocument, op: unknown) => previewSolObjects(source, [op], undefined, draft);
  expect(test(doc, { ...layout, top: -1 })).toMatchObject({ ok: false, code: "invalid_parameters" });
  expect(test({ ...doc, items: [{ ...frame, locked: true }, image] }, layout)).toMatchObject({ ok: false, code: "object_protected" });
  expect(test({ ...doc, items: [frame, { ...image, rotation: 1 }] }, layout)).toMatchObject({ ok: false, code: "unsupported_action" });
  expect(previewSolObjects(doc, [layout], { ids: [image.id], keepCenter: true }, draft)).toMatchObject({ ok: false, code: "goal_mismatch" });
  expect(test(doc, { ...layout, width: .44003 })).toMatchObject({ ok: false, code: "outside_frame" });
  const wider = { ...doc, items: [frame, { ...image, w: 400.03 }] };
  expect(test(wider, { ...layout, left: .6 })).toMatchObject({ ok: false, code: "outside_frame" });
});
