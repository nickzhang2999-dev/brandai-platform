import type { SolCanvasTaskView } from "@brandai/contracts";
import { selectOwnedExportScene } from "../../lib/owned-canvas-export";
import type { OwnedCanvasDocument } from "../../lib/owned-canvas-model";
import { FRAME_MEASUREMENT, measureFrameRows } from "../../lib/sol-frame-review";

/** Recompute measurements from a saved frame only. Old notes are never
 * treated as a fresh inspection, even when the geometry still matches. */
export function frameReviewForDisplay(row: SolCanvasTaskView | null, document?: OwnedCanvasDocument | null, revision?: number) {
  const visual = row?.visual, receipt = row?.visualReceipt;
  if (!row || visual?.scope !== "rendered_frame") return;
  const unavailable = { state: "unverified" as const };
  if (!visual.frameId || visual.revision !== row.revision || visual.width <= 0 || visual.height <= 0 ||
      receipt?.state !== "valid" || receipt.scope !== visual.scope || receipt.inputSha256 !== visual.renderSha256 ||
      receipt.serviceDispatch !== "attempted" || receipt.provider?.requestId !== receipt.requestId || receipt.provider.dispatch !== "attempted" ||
      !visual.evidence[0]?.trim()) return unavailable;
  // The first entry is always the visual finding. Do not parse model prose into measurements.
  const before = visual.evidence.slice(1).filter(v => v.startsWith(FRAME_MEASUREMENT));
  const saved = { visual, before, frameId: visual.frameId };
  if (!document || revision === undefined || revision < row.revision) return { ...saved, state: "history" as const };
  try {
    const scene = selectOwnedExportScene(document, { frameId: visual.frameId });
    const after = before.length ? measureFrameRows(scene) : [];
    if (revision === row.revision) {
      if (before.join("\n") !== after.join("\n")) return unavailable;
      return { ...saved, state: "current" as const };
    }
    return { ...saved, state: "changed" as const, after, revision };
  } catch {
    // A deleted or hidden frame cannot be matched by its name or replaced with the whole page.
    return { ...saved, state: "history" as const };
  }
}

function Measurements({ title, rows }: { title: string; rows: string[] }) {
  return <section className="space-y-1 rounded-lg bg-muted p-2">
    <p className="font-medium">{title}</p>
    {rows.length ? rows.map((row,i) => <p key={i}>{row.slice(FRAME_MEASUREMENT.length)}</p>)
      : <p>本版未找到可测量的横排文字框，请直接查看画面。</p>}
  </section>;
}

export function SolFrameReview({ review, expanded, onOpen }: {
  review: NonNullable<ReturnType<typeof frameReviewForDisplay>>;
  expanded: boolean;
  onOpen?: (id: string) => void;
}) {
  if (review.state === "unverified") return <p role="status" className="text-xs">未能核对画框审稿证据，不能据此判断成图。</p>;
  const { visual, before } = review;
  const compare = review.state === "changed" && before.length > 0;
  return <div className="space-y-2 text-xs leading-5">
    {review.state !== "current" && <p role="status">当前画布已变更，以上为历史审稿意见。</p>}
    <details open={expanded} className="space-y-2">
      <summary>视觉审稿 · 版本 {visual.revision}</summary>
      {visual.evidence.filter((value,i) => !i || !value.startsWith(FRAME_MEASUREMENT)).map((value,i) => <p key={i}>{value}</p>)}
    </details>
    {!!before.length && <details className="space-y-2">
      <summary>{compare ? "对照修改前后的文字与横线" : "查看审稿时的文字与横线"}</summary>
      <Measurements title={"审稿时 · 版本 " + visual.revision} rows={before}/>
      {compare && <>
        <Measurements title={"当前 · 版本 " + review.revision} rows={review.after}/>
        <p>这里只对照同一画框的布局，没有重新看图或调用模型。需要复审时，请打开新版画框并单独确认。</p>
      </>}
    </details>}
    {onOpen && (review.state === "current" || review.state === "changed") &&
      <button type="button" className="sd-link min-h-8" onClick={() => onOpen(review.frameId)}>
        {review.state === "current" ? "对照审稿原画框" : "查看新版画框"}
      </button>}
  </div>;
}
