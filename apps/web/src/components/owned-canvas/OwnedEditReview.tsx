"use client";
import { useEffect, useRef, useState } from "react";
import type { createOwnedEditorApi, GenerationTask } from "./owned-editor-api";

type Api = ReturnType<typeof createOwnedEditorApi>;
type Receipt = Awaited<ReturnType<Api["editReview"]>>;
export type ReworkReceipt = Receipt & {
  decision: "NEEDS_CHANGES"; reason: string; originBriefId: string; resumeBriefId: string; source: NonNullable<Receipt["source"]>;
};
export type ReworkAction = (receipt: ReworkReceipt) => Promise<void>;
type Props = { onRework?: ReworkAction; api: Api | null; canEdit: boolean; requestId: string; image: GenerationTask["results"][number]; instruction: string };

export function OwnedEditReview({ api, canEdit, requestId, image, instruction, onRework }: Props) {
  const [open, setOpen] = useState(false), [attempt, setAttempt] = useState(0);
  const [receipt, setReceipt] = useState<Receipt | null>(null), [error, setError] = useState("");
  const [loaded, setLoaded] = useState({ before: false, after: false }), [saving, setSaving] = useState(false);
  const [reason, setReason] = useState("");
  const activeView = useRef<symbol | null>(null);
  useEffect(() => {
    const current = Symbol();
    activeView.current = current;
    setReceipt(null); setReason(""); setError(""); setSaving(false); setLoaded({ before: false, after: false });
    if (open && api) void api.editReview(requestId, image.versionId, image.assetSha256).then(value => {
      if (current === activeView.current) { setReceipt(value); setReason(value.reason ?? ""); }
    }).catch((e: Error) => { if (current === activeView.current) setError(e.message); });
    return () => { activeView.current = null; };
  }, [api, open, attempt, requestId, image.versionId, image.assetSha256]);

  async function decide(decision: "ACCEPTED" | "NEEDS_CHANGES") {
    if (!api || !canEdit || !receipt?.source || saving || !loaded.before || !loaded.after) return;
    if (decision === "NEEDS_CHANGES" && !reason.trim()) return;
    const current = activeView.current;
    setSaving(true); setError("");
    try {
      const saved = await api.editReview(requestId, image.versionId, image.assetSha256, {
        requestId, revision: receipt.revision, outputSha256: image.assetSha256,
        sourceAssetId: receipt.source.assetId, sourceSha256: receipt.source.sha256, decision,
        ...(decision === "NEEDS_CHANGES" && { reason: reason.trim(), sourceVersionId: receipt.source.versionId ?? null }),
      });
      if (current === activeView.current) { setReceipt(saved); setReason(saved.reason ?? ""); }
    } catch (e) {
      if (current === activeView.current) setError(e instanceof Error ? e.message : "核对记录待确认，请重新读取。");
    } finally { if (current === activeView.current) setSaving(false); }
  }

  const reworkReview: ReworkReceipt | null = receipt?.decision === "NEEDS_CHANGES" && receipt.reason &&
    receipt.source?.shapeId && receipt.originBriefId && receipt.resumeBriefId
    ? {...receipt, decision:"NEEDS_CHANGES", reason:receipt.reason, source:receipt.source,
       originBriefId:receipt.originBriefId, resumeBriefId:receipt.resumeBriefId} : null;
  const disabled = !canEdit || saving || !!error || !loaded.before || !loaded.after;
  return <section className="rounded-xl border border-border p-2 text-xs" aria-label="修改前后核对">
    <button type="button" className="text-primary underline" aria-expanded={open} onClick={() => setOpen(!open)}>核对修改前后</button>
    {open && <div className="mt-2 space-y-2">
      <p className="whitespace-pre-wrap break-words"><strong>修改要求　</strong>{instruction}</p>
      {receipt && <>
        <div className="grid grid-cols-2 gap-2">{([
          ["before", "实际使用的底图", receipt.sourceUrl, receipt.source],
          ["after", "修改稿", image.url, image],
        ] as const).map(([side, label, url, size]) => <figure key={side} className="min-w-0">
          <figcaption>{label}{size && <span className="block text-muted-foreground">{size.width} × {size.height}</span>}</figcaption>
          {url ? <a href={url} target="_blank" rel="noreferrer" aria-label={`打开${label}原图`}>
            <img src={url} alt={label} className="max-h-44 w-full rounded object-contain"
              onLoad={() => setLoaded(prev => ({ ...prev, [side]: true }))}
              onError={() => { setLoaded(prev => ({ ...prev, [side]: false })); setError("对照图片读取失败，请重新读取。"); }} />
          </a> : <span>原版本无法核实</span>}
        </figure>)}</div>
        <p role="status">{receipt.decision === "ACCEPTED" ? "人工核对：符合修改要求" : receipt.decision === "NEEDS_CHANGES" ? "人工核对：需要返工" : "图片已生成 · 修改效果待人工核对"}</p>
        {receipt.reason && <div><strong>已保存的返工原因</strong><p className="whitespace-pre-wrap break-words">{receipt.reason}</p></div>}
        {canEdit && receipt.source && <label className="block">返工原因
          <textarea className="mt-1 w-full rounded border p-2" value={reason} maxLength={500} disabled={saving}
            onChange={e => setReason(e.target.value)} placeholder="指出哪些地方要重做，哪些要保持原样。"/>
        </label>}
        {canEdit && receipt.decision === "NEEDS_CHANGES" && receipt.reason && receipt.originBriefId && !receipt.resumeBriefId &&
          <p>原会话当前无法续接，已保存的返工原因仍可查阅。</p>}
        {canEdit && receipt.source && <div className="flex flex-wrap gap-3">
          <button type="button" className="text-primary disabled:opacity-40" disabled={disabled || receipt.decision === "ACCEPTED"} onClick={() => void decide("ACCEPTED")}>确认符合要求</button>
          <button type="button" className="underline disabled:opacity-40" disabled={disabled || !reason.trim() || (receipt.decision === "NEEDS_CHANGES" && reason.trim() === receipt.reason)} onClick={() => void decide("NEEDS_CHANGES")}>{receipt.decision === "NEEDS_CHANGES" ? "保存返工原因" : "需要返工"}</button>
          {onRework && reworkReview &&
            <button type="button" className="underline disabled:opacity-40" disabled={disabled || reason.trim() !== receipt.reason} onClick={() => {
              const current = activeView.current;
              setSaving(true);
              void onRework(reworkReview)
                .catch(e => { if (activeView.current === current) setError(e instanceof Error ? e.message : "请重新读取返工记录。"); })
                .finally(() => { if (activeView.current === current) setSaving(false); });
            }}>从原稿继续返工</button>}
        </div>}
      </>}
      {!receipt && !error && <p role="status">正在读取核对记录…</p>}
      {error && <p role="alert">{error} <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>重新读取</button></p>}
    </div>}
  </section>;
}
