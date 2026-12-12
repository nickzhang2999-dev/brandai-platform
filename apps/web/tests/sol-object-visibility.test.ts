import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { exportOwnedSvg } from "../src/lib/owned-canvas-export";
import { emptyOwnedDocument, parseOwnedDocument, serializeOwnedDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { previewSolObjects, querySolObjects } from "../src/lib/sol-object-harness";

const frame: OwnedCanvasItem = { id: "shape:frame", kind: "frame", x: 0, y: 0, w: 300, h: 200,
  rotation: 0, opacity: 1, fill: "white", strokeWidth: 0 };
const title: OwnedCanvasItem = { ...frame, kind: "text", id: "shape:title", frameId: frame.id, x: 20, y: 20,
  w: 80, h: 40, text: "SALE", fontSize: 24, fill: "#ff0000" };
const product: OwnedCanvasItem = { ...frame, kind: "image", id: "shape:product", frameId: frame.id,
  x: 77, y: 80, w: 80, h: 100, url: "/product.png", crop: { x: .15, y: 0, w: .8, h: .95 }, flipX: true };
const cover: OwnedCanvasItem = { ...frame, kind: "shape", id: "shape:cover", shape: "rect", frameId: frame.id,
  x: 150, y: 10, w: 120, h: 60, fill: "black" };
const scene = (...items: OwnedCanvasItem[]) => ({ ...emptyOwnedDocument(), items });
const move = (item: OwnedCanvasItem, dx: number, dy = 0) => ({ id: item.id, action: "move", dx, dy });
const edit = { id: title.id, action: "text", value: "NEW" };

async function hasRed(...items: OwnedCanvasItem[]) {
  const svg = await exportOwnedSvg(scene(...items), { frameId: frame.id });
  const pixels = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
  for (let i = 0; i < pixels.length; i += 4)
    if (pixels[i]! > 180 && pixels[i+1]! < 80 && pixels[i+2]! < 80 && pixels[i+3]! > 0) return true;
  return false;
}

describe("Sol object export visibility", () => {
  it("identifies the overlying layer and protects the same title that disappears in the frame export", async () => {
    const locked = { ...title, locked: true };
    expect(await hasRed(frame, locked, cover)).toBe(true);
    expect(await hasRed(frame, locked, { ...cover, x: 10 })).toBe(false);
    const doc = scene(frame, locked, cover);
    expect(previewSolObjects(doc, [move(cover, -140)])).toMatchObject({
      ok: false, code: "object_protected", reason: "object_fully_covered", count: 1,
      impacts: [{ id: title.id, coverId: cover.id, frameId: frame.id, locked: true }],
    });
    expect(doc.items[2]).toBe(cover);
    expect(previewSolObjects(doc, [move(cover, -140), move(cover, 0, 90)])).toMatchObject({
      ok: true, affected: [cover.id],
    });
  });

  it("checks either moving side, final opacity, rotation and native stacking order", () => {
    const doc = scene(frame, title, cover);
    expect(previewSolObjects(doc, [edit, move(title, 140)])).toMatchObject({
      ok: false, code: "invalid_geometry", reason: "object_fully_covered",
    });
    const rotated = { ...cover, x: 70, y: 10, w: 60, h: 100, rotation: Math.PI / 2, opacity: .3 };
    expect(previewSolObjects(scene(frame, title, rotated), [
      { id: cover.id, action: "opacity", value: 1 }, move(cover, 40),
    ])).toMatchObject({ ok: false, reason: "object_fully_covered" });
    expect(previewSolObjects(scene(frame, cover, title), [move(title, 140)])).toMatchObject({ ok: true });
    for (const variant of [{ opacity: .9 }, { fill: "none" }, { fill: "#0000" }, { fill: "#00000088" },
      { fill: "rgba(0,0,0,0.8)" }, { hidden: true }, { shape: "ellipse" as const }, { w: 40 }])
      expect(previewSolObjects(scene(frame, title, { ...cover, ...variant }), [move(title, 140)])).toMatchObject({ ok: true });
    expect(previewSolObjects(scene(frame, title, { ...cover, x: 0 }), [move(cover, 5)])).toMatchObject({ ok: true });
  });

  it("checks each ancestor frame, permits recovery, and distinguishes image bleed from a missing product", async () => {
    const inner = { ...frame, id: "shape:inner", frameId: frame.id, w: 500 };
    const nested = { ...title, frameId: inner.id };
    const doc = scene(frame, inner, nested, product);
    expect(await hasRed(frame, inner, { ...nested, x: 310 })).toBe(false);
    for (const dx of [220, 290])
      expect(previewSolObjects(doc, [move(title, dx)])).toMatchObject({
        ok: false, code: "outside_frame", reason: "content_clip_changed", frameId: frame.id,
        impacts: [{ id: title.id, before: "inside", after: dx === 220 ? "partial" : "outside" }],
      });
    expect(previewSolObjects(doc, [move(title, 290), move(title, -180)])).toMatchObject({ ok: true });
    expect(previewSolObjects(doc, [move(product, -90)])).toMatchObject({ ok: true });
    expect(previewSolObjects(doc, [move(product, -200)])).toMatchObject({
      ok: false, code: "outside_frame", impacts: [{ id: product.id, after: "outside" }],
    });
    expect(previewSolObjects(scene(frame, { ...title, x: -10 }), [move(title, 20)])).toMatchObject({ ok: true });
  });

  it("checks a shared export, without treating overlays on an independent draft as hidden content", () => {
    const second = { ...frame, id: "shape:second" };
    const title2 = { ...title, id: "shape:title2", frameId: second.id, locked: true };
    const layer = { ...cover, frameId: second.id };
    expect(previewSolObjects(scene(frame, title, second, layer), [move(title, 140)])).toMatchObject({ ok: true });
    const nested = { ...second, frameId: frame.id, locked: true };
    expect(previewSolObjects(scene(frame, nested, { ...title2, locked: false }, cover), [move(cover, -140)]))
      .toMatchObject({ ok: false, code: "object_protected", impacts: [{ id: title2.id, frameId: frame.id }] });
    expect(previewSolObjects(scene(frame, product, { ...cover, w: 150, h: 180 }), [move(cover, -100)]))
      .toMatchObject({ ok: false, impacts: [{ id: product.id, coverId: cover.id }] });
    const doc = parseOwnedDocument(serializeOwnedDocument(scene(frame, product, title, second, title2, layer)));
    const preview = previewSolObjects(doc, [edit]);
    expect(preview).toMatchObject({ ok: true, affected: [title.id] });
    if (!preview.ok) throw Error("expected a safe edit");
    const saved = parseOwnedDocument(serializeOwnedDocument(preview.document));
    expect(saved.items).toEqual(doc.items.map(item => item.id === title.id ? { ...item, text: edit.value } : item));
  });

  it("prioritizes a locked emblem in a bounded receipt even when a full draft is covered", () => {
    const labels = Array.from({ length: 20 }, (_, n) => ({ ...title, id: "shape:label_" + n, y: 5 + n * 8 }));
    const emblem = { ...cover, id: "shape:emblem", x: 10, w: 60, locked: true };
    const panel = { ...cover, h: 200, y: 0, fill: "rgba(25,30,0,1)" };
    const doc = scene(frame, ...labels, emblem, panel);
    const result = previewSolObjects(doc, [move(panel, -150)]);
    expect(result).toMatchObject({ ok: false, code: "object_protected", reason: "object_fully_covered", count: 21 });
    if (!("impacts" in result)) throw Error("expected a list of affected objects");
    expect(result.impacts).toHaveLength(16);
    expect(result.impacts[0]).toMatchObject({ id: emblem.id, locked: true, coverId: panel.id });
    const read = querySolObjects(doc, { mode: "read", id: frame.id }, []);
    expect(read).toMatchObject({ moveImpact: { count: 23, protectedIds: [emblem.id] } });
    if (!("moveImpact" in read)) throw Error("expected a move scope");
    expect(read.moveImpact!.ids).toHaveLength(16);
    const outline = { ...emblem, fill: "none", strokeWidth: 0 };
    expect(previewSolObjects(scene(frame, outline, panel), [move(panel, -150)])).toMatchObject({ ok: true });
  });

  it("exposes the protected move scope before a grouped edit and permits an independent text correction", () => {
    const groupId = "group:merch";
    const doc = scene(frame, { ...title, groupId }, { ...product, groupId, locked: true });
    const read = querySolObjects(doc, { mode: "read", id: title.id }, [title.id]);
    expect(read).toMatchObject({
      stackIndex: 1, moveImpact: { count: 2, ids: [title.id, product.id], protectedIds: [product.id] },
      capabilities: expect.arrayContaining(["text"]),
    });
    expect(read).not.toMatchObject({ capabilities: expect.arrayContaining(["move"]) });
    expect(previewSolObjects(doc, [move(title, 10)])).toMatchObject({
      ok: false, code: "object_protected", moveImpact: { protectedIds: [product.id] },
    });
    expect(previewSolObjects(doc, [edit])).toMatchObject({ ok: true, affected: [title.id] });
  });
});
