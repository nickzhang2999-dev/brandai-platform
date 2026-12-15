"use client";

import { canResume, type UploadRow } from "./owned-upload-batch";

function status(row: UploadRow) {
  switch (row.state) {
    case "queued": return "等待导入";
    case "uploading": return "提交中";
    case "saving": return "保存中 · " + (row.task?.progress ?? 0) + "%";
    case "placed": return row.reused ? "已复用项目素材" : "已加入画布";
    case "existing": return "画布已有，未重复加入";
    case "hidden": return "画布已有，保持隐藏";
    case "duplicate": return "重复图片";
    case "invalid": return "文件不可用";
    case "failed": return "未完成";
    case "stored": return "已入库，待加入画布";
    case "unknown": return "上传结果待确认";
    case "pending": return "已受理，待确认";
  }
}
const button = "rounded-full border border-border bg-card px-2.5 py-1.5 text-xs font-medium disabled:opacity-40";

export function OwnedUploadBatch({ rows, busy, readOnly, onRetry, onOrganize, onClose }: {
  rows: UploadRow[]; busy: boolean; readOnly: boolean;
  onRetry(index: number): void; onOrganize(): void; onClose(): void;
}) {
  const count = rows.filter(row => row.state === "placed").length;
  const existing = rows.filter(row => row.state === "existing" || row.state === "hidden").length;
  const pending = rows.filter(row => !["placed", "existing", "hidden", "invalid", "duplicate"].includes(row.state)).length;
  return <section aria-label="批量导入图片" className="rounded-2xl border border-border bg-card p-3 text-xs">
    <div className="flex items-center gap-2">
      <h3 className="flex-1 font-semibold">批量导入</h3>
      <span role="status">已加入 {count} / {rows.length}{existing > 0 && " · 已有 " + existing}</span>
      {!busy && <button className={button} type="button" onClick={onClose}>结束本批</button>}
    </div>
    <ol className="my-2 divide-y divide-border">
      {rows.map((row,index) => <li key={index} data-upload-state={row.state} className="flex items-center gap-2 py-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {row.material ? <img src={row.material.url} loading="lazy" alt="" className="h-10 w-10 shrink-0 rounded-lg bg-muted object-contain"/>
          : <span className="w-10 shrink-0 text-center text-muted-foreground">{index+1}</span>}
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" title={row.name}>{row.name}</p>
          <p className="mt-1 break-words text-muted-foreground">{status(row)}{row.note && " · " + row.note}</p>
        </div>
        {canResume(row) && <button className={button} type="button" disabled={busy || readOnly} onClick={() => onRetry(index)}>
          {row.state === "failed" ? "重试这张" : row.state === "stored" ? "加入画布" : row.state === "unknown" ? "按原编号确认" : "检查原任务"}
        </button>}
      </li>)}
    </ol>
    {pending > 0 && <p className="mb-2 leading-5 text-muted-foreground">请保留本页，已受理的图片会在后台继续处理。关闭后可在任务记录中查找。</p>}
    {count + existing > 0 && <div className="space-y-2 border-t border-border pt-3">
      <p className="leading-5 text-muted-foreground">可标记产品、品牌标识、文案或风格图。在项目资料中确认保存后，后续创作可沿用。</p>
      <button type="button" className={button} disabled={busy || readOnly} onClick={onOrganize}>设置素材职责</button>
    </div>}
  </section>;
}
