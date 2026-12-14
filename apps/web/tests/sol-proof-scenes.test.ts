import { describe, expect, it } from "vitest";
import { emptyOwnedDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { decodeOwnedCanvas, encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { exportOwnedSvg, selectOwnedExportScene } from "../src/lib/owned-canvas-export";
import { previewSolObjects, solObjectReadback } from "../src/lib/sol-object-harness";
import { compareSolProofs, collectSolProofs, isProofText, proofTextPlacement } from "../src/components/owned-canvas/sol-proof-scenes";

const frame: OwnedCanvasItem = { id: "shape:frame", kind: "frame", x: 100, y: 50, w: 700, h: 350, rotation: 0, opacity: 1 };
const copy: OwnedCanvasItem = { ...frame, frameId: frame.id, id: "shape:label", kind: "text", text: "山野轻行", x: 135, y: 70, w: 210, h: 60 };
const image: OwnedCanvasItem = { ...frame, id: "shape:img", kind: "image", url: "/asset", imageNumber: 8 };
function doc(...items: OwnedCanvasItem[]) { return { ...emptyOwnedDocument(), items }; }

describe("Sol proof desk shares the native editor export scope", () => {
  it("compares verified changes in their own frames and drops stale or incomplete receipts", () => {
    const other = { ...frame, id: "shape:second", x: 900 };
    const second = { ...copy, frameId: other.id, id: "shape:other-label", x: 950 };
    const source = doc(frame, copy, other, second);
    const plan = previewSolObjects(source, [copy, second].map(i => ({ action: "text", id: i.id, value: "微风" })));
    if (!plan.ok) throw new Error(plan.code);
    const after = solObjectReadback(plan.document, plan.affected);
    const proposal = { previewId: crypto.randomUUID(), operations: plan.operations,
      changes: solObjectReadback(source, plan.affected).map((before, i) => ({ before, after: after[i]! })) };
    const comparison = compareSolProofs(source, proposal);
    expect(comparison?.scopes.map(p => p.scope.frameId)).toEqual([frame.id, other.id]);
    expect(comparison?.after.items[1]?.text).toBe("微风");
    expect(source.items[1]?.text).toBe("山野轻行");
    expect(compareSolProofs(source, { ...proposal, changes: proposal.changes.slice(1) })).toBeUndefined();
    expect(compareSolProofs(doc(frame, { ...copy, x: 155 }, other, second), proposal)).toBeUndefined();
    expect(compareSolProofs(doc(frame, copy, other, { ...second, locked: true }), proposal)).toBeUndefined();
    proposal.changes[1]!.after.text = "不相符";
    expect(compareSolProofs(source, proposal)).toBeUndefined();
  });

  it("reports world movement even when each preview fits the same artwork to its own bounds", async () => {
    const local = doc({ ...frame, fill: "#ffffff" });
    const saved = await decodeOwnedCanvas(await encodeOwnedCanvas(local));
    const plan = previewSolObjects(saved, [{ action: "move", id: frame.id, dx: 56, dy: -7.5 }]);
    if (!plan.ok) throw new Error(plan.code);
    const before = solObjectReadback(saved, plan.affected)[0]!;
    const after = solObjectReadback(plan.document, plan.affected)[0]!;
    const proposal = { previewId: crypto.randomUUID(), operations: plan.operations, changes: [{ before, after }] };
    const comparison = compareSolProofs(local, proposal);
    expect(comparison?.scopes.map(p => p.scope)).toEqual([{}, { frameId: frame.id }]);
    expect(comparison?.moveHint).toContain("向右移动 56 px，向上移动 7.5 px");
    expect(compareSolProofs(saved, proposal)?.moveHint).toEqual(comparison?.moveHint);
    expect(compareSolProofs(doc({ ...local.items[0]!, locked: true }), proposal)).toBeUndefined();
  });

  it("does not treat fully transparent native text as copy or a frame heading", () => {
    for (const fill of ["rgba(0, 0, 0, 0)", "rgba(2,3,4,0%)", "#fff0", "#FEFEFE00"]) {
      const invisible = { ...copy, id: "shape:invisible", fill, text: "Invisible", fontSize: 90 };
      expect(isProofText(invisible)).toBe(false);
      expect(collectSolProofs(doc(frame, invisible, copy)).pieces[0]?.title).toBe(copy.text);
    }
    for (const fill of ["rgba(0, 0, 0, 0.1)", "#fff1", "#FEFEFE01", "#000"]) {
      expect(isProofText({ ...copy, fill })).toBe(true);
    }
  });

  it("keeps frame order, equal titles and ancestor visibility without exposing hidden siblings", async () => {
    const other = { ...frame, id: "shape:other", locked: true };
    const nested = { ...frame, id: "shape:nested", frameId: other.id };
    const label = { ...copy, id: "shape:nested-copy", frameId: nested.id };
    const hidden = { ...frame, id: "shape:hidden", hidden: true };
    const source = doc(frame, copy, other, nested, label, hidden, { ...image, frameId: hidden.id },
      { ...copy, id: "shape:old", hidden: true, fontSize: 72, text: "OLD COPY" });
    const original = structuredClone(source);
    const { pieces, owner, flags } = collectSolProofs(source);
    expect(pieces.map(p => p.id)).toEqual([frame.id, other.id, nested.id]);
    expect(owner.get(copy.id)).toBe(frame.id);
    expect(owner.get(label.id)).toBe(nested.id);
    expect(flags.get(label.id)?.locked).toBe(true);
    expect(owner.has(image.id)).toBe(false);
    expect(pieces[0]?.title).toEqual(pieces[2]?.title);
    const svg = await exportOwnedSvg(source, pieces[0]!.scope);
    expect(svg).toContain(copy.text);
    expect(svg).not.toContain("OLD COPY");
    expect(source).toEqual(original);
  });

  it("does not expand a grouped standalone work into a hidden member or an adjacent image", () => {
    const grouped = { ...image, groupId: "group:art" };
    const letter = { ...copy, frameId: undefined, groupId: grouped.groupId };
    const photo = { ...image, id: "shape:next", imageNumber: 9 };
    const source = doc(grouped, letter, { ...letter, id: "shape:secret", hidden: true }, photo);
    const { pieces, owner } = collectSolProofs(source);
    expect(pieces).toHaveLength(2);
    const piece = pieces.find(p => p.id === owner.get(letter.id))!;
    expect(selectOwnedExportScene(source, piece.scope).document.items.map(i => i.id)).toEqual([grouped.id, letter.id]);
    expect(owner.get(photo.id)).toBe(photo.id);
  });

  it("retains the full loose layout alongside independent images and never reuses a missing source", () => {
    const title = { ...copy, frameId: undefined };
    const source = doc(title, image);
    const { pieces } = collectSolProofs(source);
    expect(pieces).toHaveLength(2);
    expect(selectOwnedExportScene(source, pieces[0]!.scope).document.items).toEqual(source.items);
    expect(() => selectOwnedExportScene(doc(title), pieces[1]!.scope)).toThrow();
    expect(collectSolProofs(doc({ ...title, hidden: true })).pieces).toHaveLength(0);
    expect(() => collectSolProofs(doc(copy))).toThrow();
    expect(() => collectSolProofs({ ...source, warnings: ["unsupported"] })).toThrow();
  });

  it("prefers a written heading over a large page number and retains original line breaks in the source", () => {
    const folio = { ...copy, id: "shape:folio", text: "12", fontSize: 100 };
    const heading = { ...copy, text: "山野\n轻行", fontSize: 58 };
    const source = doc(frame, folio, heading);
    const { pieces } = collectSolProofs(source);
    expect(pieces[0]?.title).toBe("山野轻行");
    expect(source.items.at(-1)?.text).toBe("山野\n轻行");
    expect(collectSolProofs(doc(frame, folio)).pieces[0]?.title).toBe("12");
  });

  it("uses rotated frame corners when checking text, without claiming to inspect embedded lettering", () => {
    const rotated = { ...frame, rotation: Math.PI / 2 };
    expect(proofTextPlacement({ ...copy, x: -200, y: 80 }, rotated)).toBe("inside");
    expect(proofTextPlacement({ ...copy, x: 45 }, rotated)).toBe("clipped");
    expect(proofTextPlacement(copy, rotated)).toBe("outside");
    const outside = { ...copy, id: "shape:outside", fontSize: 72, y: 500, text: "画框之外" };
    expect(collectSolProofs(doc(frame, outside, copy)).pieces[0]?.title).toBe(copy.text);
    expect(isProofText(image)).toBe(false);
    expect(isProofText({ ...copy, opacity: 0 })).toBe(false);
    expect(isProofText({ ...copy, fill: "none" })).toBe(false);
  });
});
