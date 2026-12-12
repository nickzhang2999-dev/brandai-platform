import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { exportOwnedSvg } from "../src/lib/owned-canvas-export";
import { emptyOwnedDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { previewSolObjects } from "../src/lib/sol-object-harness";

const frame: OwnedCanvasItem = {
  id: "shape:frame", kind: "frame", x: 0, y: 0, w: 200, h: 200, rotation: 0,
  fill: "white", strokeWidth: 0, opacity: 1,
};
const red: OwnedCanvasItem = {
  id: "shape:badge", kind: "shape", shape: "rect", frameId: frame.id, x: 160, y: 160,
  w: 28, h: 28, fill: "#ff0000", strokeWidth: 0, rotation: 0, opacity: 1, locked: true,
};
const resize = (width: number, height = width) => ({ action: "resize", id: frame.id, width, height });
const rotate = (degrees: number) => ({ action: "rotate", id: frame.id, degrees });
const scene = (...items: OwnedCanvasItem[]) => ({ ...emptyOwnedDocument(), items });

async function redPixels(parent: OwnedCanvasItem) {
  const svg = await exportOwnedSvg(scene(parent, red), { frameId: parent.id });
  const bytes = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
  let pixels = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    if (bytes[i] === 255 && bytes[i+1] === 0 && bytes[i+2] === 0 && bytes[i+3] === 255) pixels++;
  }
  return pixels;
}

describe("Sol frame export impact", () => {
  it("blocks full and partial losses of a locked child seen by the native SVG exporter", async () => {
    const doc = scene(frame, red);
    const before = await redPixels(frame);
    const rotated = await redPixels({ ...frame, x: 100, y: 100 - 100 * Math.SQRT2, rotation: Math.PI / 4 });
    expect(before).toBe(784);
    expect(rotated).toBeGreaterThan(0);
    expect(rotated).toBeLessThan(before);
    expect(await redPixels({ ...frame, w: 100, h: 100 })).toBe(0);
    for (const op of [rotate(45), resize(100)]) {
      expect(previewSolObjects(doc, [op])).toMatchObject({
        ok: false, code: "object_protected", frameId: frame.id, reason: "frame_clip_changed",
        impacts: [{ id: red.id, locked: true, before: "inside", after: op.action === "rotate" ? "partial" : "outside" }],
      });
    }
    expect(doc.items).toEqual([frame, red]);
  });

  it("checks nested frame members in world coordinates and inherited locks, omitting hidden items", () => {
    const nested = { ...frame, id: "shape:inner", frameId: frame.id, x: 50, y: 50, w: 70, h: 70, locked: true };
    const title: OwnedCanvasItem = { ...red, id: "shape:title", kind: "text", locked: false, text: "第二屏", y: 1413,
      frameId: nested.id, groupId: "group:section" };
    const doc = scene({ ...frame, w: 1080, h: 2720 }, nested, title, { ...title, id: "shape:hidden", hidden: true });
    expect(previewSolObjects(doc, [resize(1080, 1280)])).toMatchObject({
      ok: false, code: "object_protected", count: 1, impacts: [{ id: title.id, locked: true, after: "outside" }],
    });
  });

  it("gives a recoverable failure for ordinary content and checks the final batch, not intermediate geometry", () => {
    const child = { ...red, locked: false };
    const doc = scene(frame, child);
    expect(previewSolObjects(doc, [resize(180)])).toMatchObject({
      ok: false, code: "outside_frame", impacts: [{ id: child.id, locked: false, after: "partial" }],
    });
    expect(previewSolObjects(doc, [resize(100), { id: child.id, action: "move", dx: -100, dy: -100 }]))
      .toMatchObject({ ok: true, affected: [frame.id, child.id] });
    expect(previewSolObjects(doc, [resize(190)])).toMatchObject({ ok: true, affected: [frame.id] });
  });

  it("uses the export frame axes and child rotation instead of world bounds", () => {
    const parent = { ...frame, x: 300, y: -40, rotation: Math.PI / 2 };
    const child = { ...red, x: 280, y: 70, rotation: Math.PI / 2 };
    expect(previewSolObjects(scene(parent, child), [resize(150)])).toMatchObject({ ok: true, affected: [frame.id] });
    expect(previewSolObjects(scene(parent, child), [resize(125)])).toMatchObject({
      ok: false, impacts: [{ id: child.id, before: "inside", after: "partial" }],
    });
  });

  it("detects changed partial clips, newly revealed objects, stroke extents and arrowheads", () => {
    const partial = { ...red, x: -10 };
    expect(previewSolObjects(scene(frame, partial), [resize(190)])).toMatchObject({ ok: true });
    for (const child of [
      { ...red, x: 180, y: 120 },
      { ...red, x: 190, y: 10, kind: "stroke" as const, points: [{ x: 0, y: 0 }], strokeWidth: 6 },
      { ...red, x: 171, y: 30, shape: "arrow" as const, points: [{ x: 6, y: 5 }, { x: 0, y: 5 }], strokeWidth: 4 },
    ]) {
      expect(previewSolObjects(scene(frame, child), [resize(190)])).toMatchObject({ ok: false, reason: "frame_clip_changed" });
    }
    expect(previewSolObjects(scene(frame, { ...red, x: 205 }), [resize(240)])).toMatchObject({
      ok: false, impacts: [{ id: red.id, before: "outside", after: "inside" }],
    });
  });

  it("does not allocate changes for cancelling actions, even when a separate edit is saved", () => {
    const title = { ...red, kind: "text" as const, id: "shape:title", text: "原标题", locked: false };
    const doc = scene(frame, title);
    const undo = [resize(100), resize(200), rotate(15), rotate(0),
      { action: "text", id: title.id, value: "新标题" }, { action: "text", id: title.id, value: "原标题" }];
    const result = previewSolObjects(doc, undo);
    expect(result).toMatchObject({ ok: true, affected: [] });
    if (!result.ok) throw Error("expected a valid batch");
    expect(result.document.items[0]).toBe(frame);
    expect(result.document.items[1]).toBe(title);
    expect(previewSolObjects(doc, [...undo, { action: "opacity", id: title.id, value: .5 }]))
      .toMatchObject({ ok: true, affected: [title.id] });
  });
});
