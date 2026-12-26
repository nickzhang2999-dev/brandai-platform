import React from "react";
import type { OmniTransferProgress } from "@brandai/contracts";

/** The count covers one signed phase. Checking the last image does not
 * authorize switching the active release or displaying a success notice. */
export function OmniTransferMeter({ progress }: { progress: OmniTransferProgress }) {
  const { stage, completed, total } = progress;
  const images = stage === "images";
  const name = images ? "图片" : "清单";
  const unit = images ? "张" : "份";
  return <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs tabular-nums">
    <span className="shrink-0 font-medium text-foreground">核对{name}　{completed.toLocaleString("zh-CN")} / {total.toLocaleString("zh-CN")}</span>
    <div role="progressbar" aria-label={name + "核对进度"} aria-valuemin={0}
      aria-valuemax={total} aria-valuenow={completed} aria-valuetext={`已核对 ${completed} / ${total} ${unit}${name}`}
      className="h-1.5 min-w-14 flex-1 overflow-hidden rounded-full bg-border">
      <div aria-hidden className="h-full rounded-full bg-primary motion-safe:transition-transform motion-safe:duration-300"
        style={{ transformOrigin:"left", transform: `scaleX(${completed / total})` }} />
    </div>
  </div>;
}
