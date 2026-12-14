import { SolCanvasReadback, type SolCanvasTaskView } from "@brandai/contracts";
import { previewSolObjects, solObjectReadback } from "../../lib/sol-object-harness";
import { fillAlpha } from "../../lib/sol-object-frame-impact";
import { assertOwnedDocumentWritable, ownedImageName, type OwnedCanvasDocument, type OwnedCanvasItem } from "../../lib/owned-canvas-model";
import { getSceneFlags } from "../../lib/owned-canvas-operations";
import { corners, rotate } from "../../lib/owned-canvas-engine/geometry";
import type { OwnedExportScope } from "../../lib/owned-canvas-export";

export type SolProof = {
  id: string;
  label: string;
  title: string;
  scope: OwnedExportScope;
  locked: boolean;
};

type Proposal = NonNullable<SolCanvasTaskView["preview"]>;

// Fitting each side to its own bounds can make a translation look unchanged.
function moveHint({ operations, changes }: Proposal) {
  if (!operations.some(op => op.action === "move")) return;
  const note = "两图分别适应窗口，整体平移可能看不出差别。";
  const first = changes[0]!;
  const dx = first.after.x - first.before.x, dy = first.after.y - first.before.y;
  if (operations.some(op => op.action !== "move") || !changes.every(({ before, after }) =>
    Math.abs(after.x - before.x - dx) <= 1e-8 && Math.abs(after.y - before.y - dy) <= 1e-8)) return note;
  const distance = (n: number) => Number(Math.abs(n).toFixed(4)) || Math.abs(n);
  const axes = [
    Math.abs(dx) > 1e-8 && `向${dx > 0 ? "右" : "左"}移动 ${distance(dx)} px`,
    Math.abs(dy) > 1e-8 && `向${dy > 0 ? "下" : "上"}移动 ${distance(dy)} px`,
  ].filter(Boolean);
  return axes.length ? `本次${axes.join("，")}。${note}` : note;
}

// Recompute on a snapshot only. A client render is never an approval or a write.
export function compareSolProofs(doc: OwnedCanvasDocument, proposal: Proposal) {
  const plan = previewSolObjects(doc, proposal.operations);
  if (!plan.ok || !plan.affected.length || plan.affected.length !== proposal.changes.length) return;
  const matches = (source: OwnedCanvasDocument, key: "before" | "after") =>
    solObjectReadback(source, plan.affected).every((object, i) => {
      const a = SolCanvasReadback.parse(object);
      const b = SolCanvasReadback.parse(proposal.changes[i]![key]);
      return (Object.keys({ ...a, ...b }) as (keyof typeof a)[]).every(k => {
        const left = a[k], right = b[k];
        return left === right || (typeof left === "number" && typeof right === "number" && Math.abs(left - right) <= 1e-8);
      });
    });
  if (!matches(doc, "before") || !matches(plan.document, "after")) return;
  const { owner, pieces } = collectSolProofs(doc);
  const affected = new Set(plan.affected.map(id => owner.get(id)));
  const scopes = pieces.filter(p => p.scope.frameId && affected.has(p.id));
  // Show the whole arrangement too for loose objects or moved frames.
  if (scopes.length < affected.size || proposal.changes.some(c => c.before.kind === "frame")) {
    scopes.unshift({id: doc.pageId, scope: {}, title: "全画布", label: "全画布", locked: false});
  }
  return { after: plan.document, scopes, moveHint: scopes[0]?.scope.frameId ? undefined : moveHint(proposal) };
}

// Frame children have world coordinates. Use the same inverse transform as native SVG export.
export function proofTextPlacement(item: OwnedCanvasItem, frame?: OwnedCanvasItem) {
  if (!frame) return "inside";
  const outside = (a: OwnedCanvasItem, b: OwnedCanvasItem) => {
    const points = corners(a).map(p => rotate({ x: p.x - b.x, y: p.y - b.y }, -b.rotation));
    return points.every(p => p.x <= 0) || points.every(p => p.x >= b.w)
      || points.every(p => p.y <= 0) || points.every(p => p.y >= b.h);
  };
  if (outside(item, frame) || outside(frame, item)) return "outside";
  return corners(item).some(p => {
    const { x, y } = rotate({ x: p.x - frame.x, y: p.y - frame.y }, -frame.rotation);
    return x < -1e-6 || y < -1e-6 || x > frame.w + 1e-6 || y > frame.h + 1e-6;
  }) ? "clipped" : "inside";
}

export function isProofText(item: OwnedCanvasItem) {
  return item.kind === "text" && item.opacity > 0 && !!item.text?.trim()
    && fillAlpha(item.fill) !== 0;
}

// Prefer a written heading to a large folio number. Keep the original editable text unchanged.
function preferHeading(next: OwnedCanvasItem, prior: OwnedCanvasItem | undefined) {
  if (!prior) return true;
  const written = (item: OwnedCanvasItem) => /\p{L}/u.test(item.text ?? "");
  return written(next) === written(prior) ? (next.fontSize ?? 24) > (prior.fontSize ?? 24) : written(next);
}

// A lightweight index only. The actual artwork, copy list and export all resolve the same native scope.
// Never create a second document, promote frame children to standalone works or unhide group members.
export function collectSolProofs(doc: OwnedCanvasDocument) {
  assertOwnedDocumentWritable(doc);
  const flags = getSceneFlags(doc.items);
  const visible = doc.items.filter(item => !flags.get(item.id)?.hidden && (item.kind === "frame" || item.opacity > 0));
  const frames = visible.filter(item => item.kind === "frame");
  const byFrame = new Map(frames.map(frame => [frame.id, frame]));
  const loose = visible.filter(item => item.kind !== "frame" && !item.frameId);
  const pieces: SolProof[] = [];
  const owner = new Map<string, string>();
  const groups = new Map<string, OwnedCanvasItem[]>();
  const copy = new Map<string, OwnedCanvasItem>();
  for (const item of visible) {
    if (item.frameId && item.kind !== "frame") owner.set(item.id, item.frameId);
    if (item.frameId && isProofText(item)) {
      const prior = copy.get(item.frameId);
      if (preferHeading(item, prior)
        && proofTextPlacement(item, byFrame.get(item.frameId)) !== "outside") copy.set(item.frameId, item);
    }
  }
  const add = (id: string, label: string, title: string | undefined, scope: OwnedExportScope, members: OwnedCanvasItem[]) => {
    const name = title?.trim().slice(0, 100).replace(/(\p{Script=Han})\r?\n(?=\p{Script=Han})/gu, "$1").replace(/\s+/g, " ");
    pieces.push({ id, label, title: name || label, scope, locked: members.some(i => flags.get(i.id)?.locked) });
    for (const item of members) owner.set(item.id, id);
  };
  frames.forEach((frame, i) => {
    const title = copy.get(frame.id)?.text;
    add(frame.id, "画框 " + String(i + 1).padStart(2, "0"), title, { frameId: frame.id }, [frame]);
  });
  // Free text and shapes can be part of an unframed layout. Keep their spatial relationship with the images.
  const looseContent = loose.find(item => !item.groupId && item.kind !== "image");
  if (looseContent) {
    add(looseContent.id, "无框排版", loose.find(isProofText)?.text,
      { itemIds: loose.map(i => i.id), expandGroups: false }, loose);
  }
  for (const item of loose) {
    if (!item.groupId) {
      if (item.kind === "image") add(item.id, ownedImageName(item), undefined, { itemIds: [item.id] }, [item]);
      continue;
    }
    const members = groups.get(item.groupId) ?? [];
    members.push(item);
    groups.set(item.groupId, members);
  }
  let serial = 0;
  for (const members of groups.values()) {
    add(members[0]!.id, "组合 " + ++serial, members.find(isProofText)?.text,
      { itemIds: members.map(i => i.id), expandGroups: false }, members);
  }
  return { pieces, owner, flags };
}
