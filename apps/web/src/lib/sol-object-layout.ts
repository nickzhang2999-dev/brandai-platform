import type { SolObjectBatch } from "@brandai/contracts";
import type { OwnedCanvasItem } from "./owned-canvas-model";

type Layout = Extract<SolObjectBatch[number], { action: "frame-layout" }>;
export type SolObjectDraft = { message: string; prior?: string };

function project(frame: OwnedCanvasItem, item: OwnedCanvasItem, op: Layout) {
  const w = frame.w * op.width, h = w * item.h / item.w;
  if (op.left + op.width > 1 + 1e-9 || op.top + h / frame.h > 1 + 1e-9) return;
  return { x: frame.x + frame.w * op.left, y: frame.y + frame.h * op.top, w, h };
}

// All three fractions are mandatory. A placement along one axis often repeats
// the other two as rounded decimals. Only resolve these on a *new* proposal.
// Existing previews, including recovered checkpoints, are always literal.
export function solFrameLayout(frame: OwnedCanvasItem, item: OwnedCanvasItem, op: Layout, draft?: SolObjectDraft) {
  const box = project(frame, item, op);
  if (!box) return;
  const { x, y, w, h } = box;
  // A subpixel adjustment in its own right is meaningful.
  if (!draft || Math.max(Math.abs(x - item.x), Math.abs(y - item.y), Math.abs(w - item.w), Math.abs(h - item.h)) < 1)
    return { op, box };

  const words = [draft.prior, draft.message].join(" ").normalize("NFKC");
  const numbers = (words.match(/\d*\.\d+|\d+/g) ?? []).map(Number);
  // Explicit fraction, percentage, canvas coordinate or displacement takes
  // precedence over a coincidental match to a rounded fraction.
  const requested = (...values: number[]) => numbers.some(n => values.some(v => Math.abs(Math.abs(v) - n) <= 1e-8));
  function repeated(ratio: number, old: number, next: number, origin: number, extent: number) {
    const current = (old - origin) / extent;
    if (ratio === current) return true;
    if (current < 0 || current > 1 || ratio === 0 || ratio === 1 || Math.abs(next - old) >= .5 ||
      requested(ratio, ratio * 100, next, next - origin, next - old)) return false;
    for (let digits = 4; digits <= 15; digits++) {
      if (Number(current.toFixed(digits)) === ratio) return true;
    }
    return false;
  }
  const keepX = repeated(op.left, item.x, x, frame.x, frame.w);
  const keepY = repeated(op.top, item.y, y, frame.y, frame.h);
  const keepSize = repeated(op.width, item.w, w, 0, frame.w) &&
    (op.width === item.w / frame.w || (Math.abs(h - item.h) < .5 && !requested(h, h - item.h)));
  const exact = { ...op, left: keepX ? (item.x - frame.x) / frame.w : op.left,
    top: keepY ? (item.y - frame.y) / frame.h : op.top, width: keepSize ? item.w / frame.w : op.width };
  if (!keepX && !keepY && !keepSize) return { op, box };
  if (!project(frame, item, exact)) return;

  // Even ratios which round-trip in JS can change a bit on the database
  // checkpoint path. Persist the native delta, never a reconstructed fraction
  // for a held coordinate or dimension. Replaying it requires no intent guess.
  const native: SolObjectBatch = [];
  const dx = keepX ? 0 : x - item.x, dy = keepY ? 0 : y - item.y;
  if (dx || dy) native.push({ action: "move", id: op.id, dx, dy });
  if (!keepSize) native.push({ action: "resize", id: op.id, width: w, height: h });
  return { native };
}
