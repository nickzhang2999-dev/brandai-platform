import type { VisualFidelityReport } from "@brandai/contracts";
import { rotate, type Bounds } from "./owned-canvas-engine/geometry";
import type { OwnedExportScene } from "./owned-canvas-export";
import { getOwnedLinePoints } from "./owned-canvas-style";
import { fillAlpha } from "./sol-object-frame-impact";

// A returned verdict alone is not evidence. Match only empty answers, never
// discard a concrete observation because it also mentions an obscured detail.
export const missingCanvasDetail = (text?: string) => !text?.trim() ||
  /^(?:看不清|不确定|不详|未知|无法(?:判断|确认|看清|辨认|识别|定位)|不可(?:辨认|见)|无依据|通过|一致|不一致|不符|符合(?:要求)?|已核对|ok|pass|fail|unknown|n\/a)[。.!！]?$/iu.test(text.trim());
export function hasCanvasReviewCoverage(report?: VisualFidelityReport | null): report is VisualFidelityReport {
  // reviewFidelity restores saved plan order, including during checkpoint recovery.
  return !!report?.checkPerformed && report.overall !== "unknown" && report.checks[0]?.id==="review" &&
    report.checks.slice(1).every((row,i)=>row.id==="structure-"+(i+1));
}
export function canvasReviewFinding(report?: VisualFidelityReport | null) {
  if (!hasCanvasReviewCoverage(report)) return;
  const check = report.checks[0]!;
  if (check.status === "unknown" || missingCanvasDetail(check.objectRegion) ||
      (missingCanvasDetail(check.observation) && missingCanvasDetail(check.evidence))) return;
  return check;
}

const px = (n: number) => Math.round(n * 10) / 10;
const eps = 1e-6;
export const FRAME_MEASUREMENT = "框内测量 · ";

/** Only measure a validated, visibility-filtered export scene. No layer ID,
 * copy, image URL or world coordinates leave the selected frame. These are
 * layout bounds, never claims about legibility, occlusion or product shape. */
export function measureFrameRows({ frame, document }: OwnedExportScene): string[] {
  if (!frame || document.items.length > 800) return [];
  const texts: Bounds[] = [], rules: Bounds[] = [], covers: Bounds[] = [];
  const inside = (b: Bounds) => b.x >= -eps && b.y >= -eps &&
    b.x + b.w <= frame.w + eps && b.y + b.h <= frame.h + eps;
  // Walk front to back. Exclude covered boxes, including a full overlaid
  // image whose transparency cannot be established from geometry alone.
  const covered = (b: Bounds) => covers.some(c => c.x <= b.x + eps && c.y <= b.y + eps &&
    c.x + c.w >= b.x + b.w - eps && c.y + c.h >= b.y + b.h - eps);
  for (let index = document.items.length - 1; index >= 0; index--) {
    const item = document.items[index]!;
    if (!item.opacity || item.hidden || item.kind === "stroke") continue;
    const origin = rotate({ x: item.x - frame.x, y: item.y - frame.y }, -frame.rotation);
    const angle = item.rotation - frame.rotation;
    const box = { ...origin, w: item.w, h: item.h };
    if (item.kind === "image" || item.kind === "frame") {
      if (Math.abs(angle) <= eps && item.opacity === 1 && (item.kind === "image" || fillAlpha(item.fill) === 1)) covers.push(box);
      continue;
    }
    let opaque = false;
    if (item.kind === "shape" && item.shape === "line") {
      const radius = (item.strokeWidth ?? 2) / 2;
      if (!radius || fillAlpha(item.stroke) === 0) continue;
      const [a, b] = getOwnedLinePoints(item);
      const start = rotate(a, angle), end = rotate(b, angle);
      if (Math.abs(start.y - end.y) > eps) continue;
      box.x += Math.min(start.x, end.x) - radius;
      box.y += start.y - radius;
      box.w = Math.abs(start.x - end.x) + 2 * radius;
      box.h = 2 * radius;
    } else {
      if (Math.abs(angle) > eps || fillAlpha(item.fill) === 0) continue;
      if (item.kind === "text") {
        if (item.text?.trim() && inside(box) && !covered(box)) texts.push(box);
        continue;
      }
      if (item.shape && item.shape !== "rect") continue;
      opaque = item.opacity === 1 && fillAlpha(item.fill) === 1;
      const radius = fillAlpha(item.stroke) === 0 ? 0 : (item.strokeWidth ?? 2) / 2;
      box.x -= radius; box.y -= radius;
      box.w += 2 * radius; box.h += 2 * radius;
    }
    if (inside(box) && box.w >= box.h * 6 && !covered(box)) rules.push(box);
    if (opaque) covers.push({ ...origin, w:item.w, h:item.h });
  }
  if (!texts.length) return [];
  // Limit the context even when a design contains a long table or notes.
  const rows = texts.sort((a,b) => a.y - b.y || a.x - b.x).slice(0, 4).map(text => {
    const rule = rules.filter(r => r.y + r.h / 2 >= text.y && r.y + r.h / 2 <= text.y + text.h &&
      r.x <= text.x && r.h <= text.h / 3 && text.x - r.x - r.w <= text.h * 2)
      .sort((a,b) => b.x - a.x)[0];
    let note = "";
    if (rule) {
      const gap = text.x - rule.x - rule.w;
      note = `，同排横线 x=${px(rule.x)}–${px(rule.x + rule.w)}，` +
        (gap >= -eps ? `间距 ${px(gap)} px，单独左移文字须留出横线` : "横线与文字框相交，请核对字形");
    }
    return FRAME_MEASUREMENT + `文字框 (${px(text.x)}, ${px(text.y)}) · ${px(text.w)} × ${px(text.h)}` + note;
  });
  return [FRAME_MEASUREMENT + `${px(frame.w)} × ${px(frame.h)} px，坐标从画框左上起算。仅列前 ${rows.length} 个可测横排文字框，需看图确认字形和遮挡。`, ...rows];
}
