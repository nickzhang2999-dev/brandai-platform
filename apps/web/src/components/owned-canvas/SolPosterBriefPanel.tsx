"use client";

import { ArrowUp, ChevronDown, Crosshair, History, LoaderCircle, RefreshCw, Sparkles } from "lucide-react";
import { SolComposer, type SolDesk } from "./SolDesk";
import { SolWorkProgress } from "./SolWorkProgress";
import { SolMark } from "./SolPersonalization";
import { useCanvasBrief } from "./useCanvasBrief";
import { SolVisualReceiptDetails } from "./SolVisualReceiptDetails";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { SolCanvasCommand, solDetailPageIssueText, type SolDetailPageCheck } from "./sol-design-placement";
import { SolDesignMemory, SolMemoryEvidence } from "./SolDesignMemory";
import { SolGenerationInputAudit } from "./SolGenerationInputAudit";
import { plannedPixelLabel, solGenerationSize, solGenerationSizeIssue } from "../../lib/sol-generation-size";
import { SolMethodReview } from "./SolMethodReview";
import { ResearchStatus, researchLabel, type ResearchSettings } from "./SolResearchMode";
import type { DraftResearch } from "./sol-desk-draft";
import { SolInspirationDraft, SolInspirationList } from "./SolInspirationDraft";
import { SolCaseResearch } from "./SolCaseResearch";
import type { MeasuredLayout } from "../../lib/sol-memory-layout";
import { SolResearchEvidence } from "./SolResearchEvidence";
import { referenceLookupNotice } from "../../lib/sol-reference-notice";
import { SolBudgetSummary, readCanvasBudget, pilotActionAvailable, pilotActionUnavailableReason, SolIterationComparison, SolIterationPermission, type IterationDraft, type SolCanvasBudget } from "./SolTaskAuthorization";
import { SolDetailLayoutControls } from "./SolDetailLayoutControls";
import { SolLayerChange, SolPosterStop, type SolDetailLayout } from "@brandai/contracts";
import type { ReworkReceipt } from "./OwnedEditReview";
import { designDeliveryEdit, posterFollowUp, posterRoles, posterRoleLabels, posterTaskLabel } from "./sol-poster-work";
import { matchesSolImageLayer, solLayerArchive } from "./sol-layer-edit";
import { SOL_REQUEST_MAX_LENGTH, SolConfirmEdit, SolImageSet, SolPosterConfirm, SolPosterInput, SolPosterReceipt, StudioGenerationView } from "@brandai/contracts";

const solAction="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50";
const solField="mt-1.5 block w-full min-w-0 rounded-xl border border-border bg-card p-2.5 text-[13px] font-normal leading-5 outline-none transition-colors focus:border-primary/60 focus:ring-2 focus:ring-primary/10";
const solRecord="space-y-2 rounded-xl border border-border bg-card p-3 text-xs leading-5 [overflow-wrap:anywhere] focus-visible:outline-primary";
const solNote="rounded-xl border border-primary/15 bg-accent-soft px-3 py-2 text-xs leading-5 text-accent-deep";

type ArchivedTarget=SolPosterInput["target"] & {requestId:string;assetId:string;versionId:string};
type CompareTarget=ArchivedTarget & {briefId:string};
export type SolPhotoQuestion = { shapeId:string; assetId:string; hash:string; revision:number; message:string };
type Props = {
  photoQuestion?:SolPhotoQuestion;
  onEndPhotoQuestion?:(sent:boolean)=>void;
  inspirationId?: string;
  desk?: SolDesk;
  workspaceId: string; projectId: string; userId: string; readOnly: boolean;
  name?: string; selectionId?: string; selectionAssetId?: string; selectionHash?: string;
  prepare: (archiveTarget?: SolPosterInput["target"]) => Promise<Omit<SolPosterInput, "mutationId">>;
  styleOptions: {assetId: string; name: string}[];
  onOpenProjectMaterials: () => void;
  onGeneration: (task: z.infer<typeof StudioGenerationView>) => void;
  generations: z.infer<typeof StudioGenerationView>[];
  canvasRevision?:number;
  activePanel?:boolean;focusBrief?:{briefId:string};
  onContinueCanvas?:(briefId:string,goal?:string,revision?:number)=>void;
  readLayout?: (target:SolPosterInput["target"])=>MeasuredLayout|null;
  onApplyCanvas:(row:SolPosterReceipt,command:z.infer<typeof SolCanvasCommand>,revision:number)=>Promise<number | void>;
  checkDetailPage: (briefId: string, moduleCount: number) => SolDetailPageCheck | null;
  onEditDetailTitle?: (briefId: string, index: number) => void;
  canDownloadDetailPage: boolean;
  onDownloadDetailPage: (briefId: string, moduleCount: number) => Promise<void>;
  rework?: ReworkReceipt | null;
  onCloseRework?: () => void;
  layerSelection?: "layer" | "group";
  onReplaceLayer: (row: SolPosterReceipt, versionId: string, assetSha256: string, stillCurrent: () => boolean) => Promise<void>;
  onReadTasks: (ids: string[]) => Promise<void>;
  onEditTask: (requestId:string,versionId?:string) => Promise<ArchivedTarget>;
  onPaintEdit?: (row:SolPosterReceipt,instruction:string,submit:(mask:string)=>Promise<void>) => Promise<void>;
  maskOpen?: boolean;
  onOpenTask: (requestId: string) => void;
};
const list = z.array(SolPosterReceipt);
const active = (r: SolPosterReceipt) => r.status === "PENDING" || r.status === "RUNNING";
const errorText = (e: unknown) => e instanceof Error ? e.message : "暂时无法读取简报。";
const wholeImageEditNotice=(reason:string)=>`整图改图暂不可用 · ${reason}。可查看已有作品，或选择「只看作品，给建议」。`;
function layerChangeLabel(change: z.infer<typeof SolLayerChange>):string {
  switch (change.kind) {
    case "batch": return "应用这 "+change.changes.length+" 项画布修改";
    case "crop": return "裁剪至原图 "+Math.round(change.w*100)+"% 宽 × "+Math.round(change.h*100)+"% 高（左 "+Math.round(change.x*100)+"%，上 "+Math.round(change.y*100)+"%）";
    case "module-title-size": return "设置标题字号 "+change.value+" px";
    case "module-title-weight": return change.value==="bold"?"将标题加粗":"将标题设为常规字重";
    case "module-title-color": return "设置标题颜色 "+change.value;
    case "module-title-line-height": return "设置标题行高 "+change.value+" 倍";
    case "module-title-family": return "设置标题字体为"+({sans:"无衬线",serif:"衬线",mono:"等宽"}[change.value]);
    case "module-title-style": return change.value==="italic"?"将标题设为斜体":"将标题设为正体";
    case "module-title-letter-spacing": return "设置标题字距 "+change.value+" px";
    case "module-group": return "组合所选模块的标题和图片";
    case "module-stack": return change.value==="title-front"?"将模块标题放在配图前方":"将模块配图放在标题前方";
    case "layer-duplicate": return "复制所选图片（水平偏移 "+change.dx+" px，垂直偏移 "+change.dy+" px）";
    case "layer-lock": return "锁定所选图层";
    case "frame-layout":
      return `按画框排版 · 左距 ${Math.round(change.left * 100)}% · 顶距 ${Math.round(change.top * 100)}% · 宽 ${Math.round(change.width * 100)}%`;
    case "module-title-text":
      return `将模块标题改为「${change.value}」`;
    case "module-title-align":
      return "将模块标题" + { left: "左对齐", center: "居中", right: "右对齐" }[change.value];
    case "rotation":
      return `设置角度 ${change.value}°`;
    case "opacity":
      return `设置不透明度 ${Math.round(change.value * 100)}%`;
    case "flip-horizontal":
      return change.value ? "开启水平翻转" : "关闭水平翻转";
  }
}

class HistoryError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
function workIds(row:SolPosterReceipt) {
  return [...new Set([...(row.deliveries??[]),...Object.values(row.imageSet??{}),row.imageRequestId,row.editRequestId,
    row.iteration?.targetRequestId,row.iteration?.editRequestId].filter((id):id is string=>!!id))];
}
function stale(row:SolPosterReceipt) { return !!(row.inspirationStale || row.references?.stale || row.memoryStale); }
function comparisonSource(row:SolPosterReceipt):{requestId:string;versionId?:string}|undefined {
  if(row.status!=="SUCCEEDED" || row.layerEdit || row.withdrawnAt || row.sessionStopped || stale(row))return;
  if(row.iteration) {
    const {reviewBriefId,versionId,editRequestId,editedVersionId}=row.iteration;
    if(!reviewBriefId || !versionId || !editRequestId || !editedVersionId || (row.editAssessment && row.editAssessment.status!=="pending"))return;
    return {requestId:editRequestId,versionId:editedVersionId};
  }
  if(row.editRequestId)return {requestId:row.editRequestId};
}
function matchesComparison(row:SolPosterReceipt,requestId:string,versionId?:string) {
  const source=comparisonSource(row);
  return source?.requestId===requestId && (!source.versionId || source.versionId===versionId);
}
const comparisonRequest="对照本次实际采用的原稿和归档修改稿，核对要求的变化与应保留内容，并指出仍需人工核对的地方。";
function SolEditComparisonResult({row}:{row:SolPosterReceipt}) {
  const comparison=row.review?.comparison;
  if(!comparison)return null;
  const outcome={pass:"机器未发现不符项",fail:"机器发现不符项",unknown:"证据不足，待核对"}[comparison.outcome];
  return <section aria-label="视觉对照结果" className="space-y-1">
    <p>原稿 · {comparison.sourceVersionId ? "归档版本 "+comparison.sourceVersionId : "原始素材"} · {comparison.sourceSha256.slice(0,12)}</p>
    <p>修改稿 · 归档版本 {comparison.outputVersionId} · {comparison.outputSha256.slice(0,12)}</p>
    <p>视觉对照 · {outcome}。请在改稿任务的「核对修改前后」确认人工验收。</p>
    {row.status==="FAILED" && <p>Sol 的文字说明尚未完成，已保存本次视觉对照。</p>}
  </section>;
}
function editParent(row:SolPosterReceipt, history:SolPosterReceipt[]) {
  const latest=history[0];
  const seen=new Set<string>();
  let turn=latest;
  while(turn && turn.status==="SUCCEEDED" && !turn.withdrawnAt && !turn.sessionStopped && !stale(turn) && !seen.has(turn.id)){
    if(turn.id===row.id)return latest?.id;
    seen.add(turn.id);
    if(!turn.conversation?.resumed || !turn.planningRecord?.parentId)break;
    const parentId=turn.planningRecord.parentId;
    turn=history.find(entry=>entry.id===parentId);
  }
  return undefined;
}

function ProductCopyEvidence({row,openMaterials}:{row:SolPosterReceipt;openMaterials:()=>void}) {
  if(row.withdrawnAt || !(row.result || row.design || row.review?.directions))return null;
  const evidence=row.productCopyEvidence;
  return <section aria-label="商品文案依据" className="space-y-1 rounded-xl bg-muted/60 p-2.5">
    <h5 className="font-medium">{evidence?.state==="confirmed" ? "商品文案依据 · 项目资料第 "+row.contextRevision+" 版" : "商品文案依据"}</h5>
    {evidence?.state==="confirmed" ? <><p className="whitespace-pre-wrap">{evidence.copy}</p><p>其他规格或功效说法须另行核对。</p></> :
     <p>{{empty:"本商品尚未填写已确认文案，方案中的卖点需核对。",
       unmatched:"项目资料未单独关联本次选中的商品，卖点需核对。",
       excluded:"本轮已排除这份商品资料中的全部确认文案。",
       unknown:"这份旧方案未记录可核对的商品文案依据。"}[evidence?.state??"unknown"]}</p>}
    <button type="button" className="underline" onClick={openMaterials}>查看当前项目资料</button>
  </section>;
}

export function SolPosterBriefPanel(input: Props) {
  const {desk}=input;
  const discuss=desk?.mode==="discuss";
  const deskEnabled=!!desk, deskReset=desk?.reset;
  // Discussion uses the server's review grant. A historical card in that view must not
  // regain edit/generation actions merely because its original author could edit.
  const props:Props=discuss ? {...input,readOnly:true} : input;
  const assistant=desk?.prefs.name ?? "Sol";
  const thread=useRef<HTMLDivElement>(null);
  const projectApi = `/api/workspaces/${encodeURIComponent(props.workspaceId)}/projects/${encodeURIComponent(props.projectId)}`;
  const endpoint = projectApi+"/sol-poster-brief", memoryEndpoint=projectApi+"/sol-design-memory";
  const journal = "sol-brief/v1/" + JSON.stringify([props.userId, props.workspaceId, props.projectId]);
  const [expanded,setOpen] = useState(false), [rows,setRows] = useState<SolPosterReceipt[]>([]);
  const open=desk ? desk.active : expanded;
  const [composerOpen,setComposerOpen]=useState(true);
  const disclosure=useRef<HTMLDetailsElement>(null);
  const [older,setOlder] = useState<SolPosterReceipt[]>([]), [historyEnd,setHistoryEnd] = useState(false);
  const visibleRows=[...rows,...older.filter(old=>!rows.some(current=>current.id===old.id))];
  const [error,setError] = useState(""), [ready,setReady] = useState(false), [busy,setBusy] = useState(false);
  const [pending,setPending] = useState<SolPosterInput | null>(null);
  const lifetime = useRef<AbortController | null>(null), locked = useRef(false);
  const revision = useRef(0);
  const historyBoundary = useRef<string | undefined>(undefined);
  const [inspectImage,setInspectImage]=useState(false);
  const [locateEditRegion,setLocateEditRegion]=useState(false);
  const [returnFor,setReturnFor]=useState<string|null>(null);
  const [iteration,setIteration]=useState<IterationDraft|null>(null);
  const [budget,setBudget]=useState<SolCanvasBudget|null>(null);
  const latestBudget=useRef<SolCanvasBudget|null>(null);
  const [layerReady,setLayerReady]=useState(false);
  const [maskReady,setMaskReady]=useState(false);
  const [detailLayoutReady,setDetailLayoutReady]=useState(false);
  const [submittedLayers,setSubmittedLayers]=useState<string[]>([]);
  const [methodsReady,setMethodsReady]=useState(false);
  const [methodPlan,setMethodPlan]=useState(false), [methodFallback,setMethodFallback]=useState(true);
  const [localResearch,setLocalResearch]=useState<DraftResearch>();
  const [pilotReady,setPilotReady]=useState(false);
  const [bindingUnavailable,setBindingUnavailable]=useState(false);
  const [agentMode,setAgentMode]=useState(false);
  const [editTarget,setEditTarget]=useState<(ArchivedTarget & {parentId?:string;title:string}) | null>(null);
  const [compareTarget,setCompareTarget]=useState<CompareTarget|null>(null);
  const selectingEdit=useRef(0);
  const [resolvingEdit,setResolvingEdit]=useState(false);
  const [unresolvedSelection,setUnresolvedSelection]=useState<"edit"|"compare"|null>(null);
  const [chosenAccess,setAccess]=useState<"suggest"|"review"|"prepare-edit"|"canvas">("suggest");
  const access=discuss?"review":chosenAccess;
  const [sessionMode,setSessionMode] = useState(false), [localMessage,setLocalMessage]=useState(""), [audience,setAudience]=useState("");
  const message=desk?.draft??localMessage;
  const setMessage=desk?.setDraft??setLocalMessage;
  const latestDraft=useRef(message);
  useLayoutEffect(()=>{ latestDraft.current=message; },[message]);
  const [remembered,setRemembered]=useState<string|null>(null);
  const [reuse,setReuse]=useState(false);
  const [fresh,setStartFresh]=useState(false), [appearanceReady,setAppearanceReady]=useState(false);
  const inspiration=desk?.inspiration;
  const preference=desk?.chooseResearch ? desk.research : localResearch;
  const standalone=preference==="standalone" && !discuss && !props.layerSelection && !props.rework;
  const startFresh=fresh || !!inspiration || standalone;
  const canText=pilotActionAvailable(budget,"text",pilotReady);
  const canGenerate=!discuss && pilotActionAvailable(budget,"generate",appearanceReady);
  const canEdit=!discuss && pilotActionAvailable(budget,"edit");
  const editUnavailableReason=pilotActionUnavailableReason(budget,"edit");
  const canPrepareLayer=props.layerSelection==="layer" && layerReady && canText && canEdit && sessionMode && agentMode;
  const pendingTargetMatches=!!pending && pending.target.shapeId===props.selectionId && pending.target.assetSha256===props.selectionHash;
  const canInspect=canText && pilotActionAvailable(budget,"vision");
  const canIterate=canInspect && maskReady && canEdit && canGenerate;
  const canReturnAfterImage=pilotActionAvailable(budget,"text",pilotReady,2);
  const [styleChoice, setStyleChoice] = useState<string | null>(null);
  const [sourceChoice,setSourceChoice]=useState<NonNullable<SolPosterInput["conversation"]>["reference"]>();
  const selectedSourceKey=sourceChoice==="current-only" ? sourceChoice : sourceChoice?.id;
  const lastForProduct = rows[0]?.target.shapeId === props.selectionId && rows[0]?.target.assetSha256 === props.selectionHash ? rows[0] : undefined;
  const styleParent=editTarget?.parentId?rows.find(row=>row.id===editTarget.parentId):lastForProduct;
  const selectedStyleId = standalone ? "" : styleChoice ?? (startFresh ? "" : styleParent?.styleReference?.assetId ?? "");
  const question=lastForProduct && !lastForProduct.withdrawnAt && !stale(lastForProduct) ? lastForProduct.conversation?.question : null;
  const asksAudience=!!question && lastForProduct?.conversation?.questionKind!=="brief";
  const latest = rows[0];
  const researchMode=preference==="standalone" ? "independent" : preference ??
    (!startFresh && latest?.researchMode==="independent" ? "independent" : "auto");
  const chooseResearch=desk?.chooseResearch ?? setLocalResearch;
  const stoppableBriefId = ready && !props.readOnly && latest?.conversation && !latest.sessionStopped ? latest.id : undefined;
  const savedDirection=visibleRows.find(row=>row.id===remembered && !row.withdrawnAt && !stale(row))?.result?.choices;
  const intent = posterFollowUp(message);
  const pinnedEditSelected = editTarget && editTarget.shapeId===props.selectionId &&
    editTarget.assetId===props.selectionAssetId && editTarget.assetSha256===props.selectionHash;
  const comparisonSelected=compareTarget && compareTarget.shapeId===props.selectionId &&
    compareTarget.assetId===props.selectionAssetId && compareTarget.assetSha256===props.selectionHash;
  const comparisonCurrent=compareTarget && visibleRows.some(row=>row.id===compareTarget.briefId && matchesComparison(row,compareTarget.requestId,compareTarget.versionId));
  const comparisonReady=!!(sessionMode && agentMode && canInspect && comparisonSelected && comparisonCurrent);
  const nativeCanvas=access==="canvas";
  const requestedDelivery = !nativeCanvas && !props.layerSelection && sessionMode && access!=="review" && !pending && !startFresh && (latest?.design || (agentMode && !latest?.imageSet))
    ? designDeliveryEdit(message,latest?.design?.items ?? [],latest?.deliveries ?? []) : null;
  const followUp = discuss || nativeCanvas || compareTarget || props.layerSelection ? {kind:"plan" as const} : (!pinnedEditSelected ? requestedDelivery : null) ?? (!pinnedEditSelected && (!agentMode || intent.kind==="status" || intent.kind==="stop" || (intent.kind==="edit" && access!=="review")) && !pending && !startFresh && sessionMode && latest && (latest.imageSet || intent.kind==="stop" || intent.kind==="status")
    ? intent : { kind: "plan" as const });
  const preparingWholeImageEdit=!props.layerSelection && !compareTarget && (pending
    ? pending.conversation?.access==="prepare-edit" && !pending.conversation.nativeCanvasOnly
    : followUp.kind==="edit" || followUp.kind==="edit-delivery" ||
      (followUp.kind==="plan" && sessionMode && agentMode && access==="prepare-edit"));
  const maySubmitLayer=canPrepareLayer && (pending ? pendingTargetMatches : !!message.trim() && !rows.some(active));
  const needsAnswer=question && !startFresh && !editTarget && (asksAudience ? !audience.trim() : !message.trim());
  const planBlocked=rows.some(active) || (compareTarget ? !comparisonReady : !canText || (inspectImage && !canInspect) || !props.name || !!needsAnswer);
  const maySubmitWork=!resolvingEdit && !unresolvedSelection && !(preparingWholeImageEdit && editUnavailableReason) &&
    (pilotReady || followUp.kind==="status" || followUp.kind==="stop") && (pending || followUp.kind!=="plan" || !planBlocked);
  const [notice, setNotice] = useState("");
  const [focusId,setFocusId]=useState<string>();
  const [refresh,setRefresh] = useState(0);
  const sourceId=props.focusBrief?.briefId;
  const pinnedReceipt=useCanvasBrief(endpoint,props.userId,open && ready && props.activePanel!==false &&
    !visibleRows.some(row=>row.id===sourceId)?sourceId:undefined,refresh);
  const focusedReceipt=pinnedReceipt?.receipt;
  const history=focusedReceipt ? [...visibleRows,focusedReceipt] : visibleRows;
  const [showAll,setShowAll]=useState(false);
  const [deskStart,setDeskStart]=useState<string>();
  const boundary=deskStart ? history.findIndex(row=>row.id===deskStart) : -1;
  const displayRows=desk ? (showAll || boundary<0 ? history : history.slice(0,boundary)).slice().reverse() : history;
  // A cached project remains mounted. A later return cannot revive a pending visual authorization.
  const panelEpoch=useRef(0);
  // Revoking and then restoring a grant still cancels the earlier preparation.
  // Scope changes affect unsent work only. Submitted operations keep their receipts.
  useLayoutEffect(()=>{
    panelEpoch.current++;
  },[access,inspectImage,locateEditRegion,returnFor,iteration,sourceChoice,selectedStyleId,reuse,inspiration,
    startFresh,editTarget,compareTarget,props.layerSelection,props.selectionAssetId,props.rework,
    canInspect,canEdit,canGenerate,canText,maskReady,agentMode,sessionMode,preference,researchMode,methodsReady,methodPlan,methodFallback]);
  useLayoutEffect(()=>{
    panelEpoch.current++;
    if(props.activePanel!==false && desk?.active!==false)return;
    selectingEdit.current++;
    setInspectImage(false);setLocateEditRegion(false);setReturnFor(null);setIteration(null);setCompareTarget(null);setResolvingEdit(false);
  },[props.activePanel,input.readOnly,props.readOnly,props.selectionId,props.selectionHash,props.photoQuestion,desk?.active,desk?.mode,desk?.reset,desk?.stale]);
  useLayoutEffect(()=>{
    if (!deskEnabled) return;
    setInspectImage(false);setLocateEditRegion(false);setReturnFor(null);setIteration(null);setCompareTarget(null);
    panelEpoch.current++;
  },[props.canvasRevision, deskEnabled]);
  const previousReset=useRef(deskReset);
  const lastBrief=useRef(latest?.id);
  useLayoutEffect(()=>{lastBrief.current=latest?.id;},[latest?.id]);
  useLayoutEffect(()=>{
    if(!deskEnabled)return;
    // Flags are per request, never restored from the text draft or a hidden channel.
    setInspectImage(false);setLocateEditRegion(false);setReturnFor(null);setIteration(null);
    setCompareTarget(null);setEditTarget(null);setAccess("suggest");setUnresolvedSelection(null);
    setResolvingEdit(false);selectingEdit.current++;
    if(deskReset===previousReset.current)return;
    previousReset.current=deskReset;
    setLocalResearch(undefined);
    setSourceChoice(undefined);setStyleChoice(null);setReuse(false);setAudience("");
    setStartFresh(true);setDeskStart(lastBrief.current);setShowAll(false);setFocusId(undefined);setNotice("");
  },[deskEnabled,deskReset,desk?.mode]);

  useEffect(()=>{
    if(!props.focusBrief)return;
    if(disclosure.current)disclosure.current.open=true;
    setShowAll(true);setOpen(true);setComposerOpen(false);setFocusId(props.focusBrief.briefId);
  },[props.focusBrief]);
  useEffect(()=>{
    if(!open || !focusId || props.activePanel===false || !ready)return;
    const target=Array.from((thread.current??disclosure.current)?.querySelectorAll<HTMLElement>("[data-brief-id]")??[])
      .find(item=>item.dataset.briefId===focusId);
    if(target){
      target.scrollIntoView({block:"nearest"});target.tabIndex=-1;target.focus({preventScroll:true});setFocusId(undefined);
    }
  },[open,focusId,rows,older,ready,props.activePanel,focusedReceipt]);
  const [applied,setApplied]=useState<{id:string;revision:number}|null>(null);
  useEffect(()=>{
    if (!props.rework) return;
    selectingEdit.current++;
    setResolvingEdit(false); setUnresolvedSelection(null); setError(""); setNotice("");
    if(disclosure.current)disclosure.current.open=true;
    setOpen(true);setComposerOpen(true);
  },[props.rework]);
  useEffect(()=>{setAudience(""); setStyleChoice(null); setSourceChoice(undefined); setInspectImage(false);setLocateEditRegion(false);setReturnFor(null);setIteration(null);setReuse(false);},[props.selectionId,props.selectionHash]);
  useEffect(()=>{
    if (!props.layerSelection) return;
    selectingEdit.current++;
    setResolvingEdit(false);setUnresolvedSelection(null);setCompareTarget(null);setEditTarget(null);setStartFresh(false);
  },[props.layerSelection,props.selectionId,props.selectionHash]);
  const styleKey="sol-composition/v2/"+JSON.stringify([props.userId,props.workspaceId,props.projectId]);
  useEffect(()=>{
    try {setRemembered(sessionStorage.getItem(styleKey));}catch{setRemembered(null);}
  },[styleKey]);
  const read = useCallback(async (signal: AbortSignal) => {
    const token = ++revision.current;
    const res = await fetch(endpoint, { headers: { "X-Novart-User": props.userId }, cache:"no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
    const data = await res.json();
    if (!res.ok) throw new HistoryError(res.status, data.error || "暂时无法读取简报。");
    const values = list.parse(data);
    if (signal.aborted || revision.current !== token) return false;
    if(values[0] && stale(values[0])){
      setSourceChoice(choice=>choice==="current-only"?choice:undefined);
      setReuse(false);setIteration(null);setReturnFor(null);
    }
    const boundary = values.at(-1)?.id;
    if (boundary !== historyBoundary.current) {
      historyBoundary.current = boundary;
      setOlder([]); setHistoryEnd(false);
    }
    const textReady=res.headers.get("X-Sol-Pilot")==="1";
    const nextBudget=readCanvasBudget(res.headers.get("X-Sol-Pilot-Budget"));
    setMethodsReady(res.headers.get("X-Sol-Omni-Methods")==="1");
    setMethodPlan(res.headers.get("X-Sol-Omni-Plan")!=="0");
    setMethodFallback(res.headers.get("X-Sol-Omni-Fallback")!=="0");
    setPilotReady(textReady);
    setBindingUnavailable(res.headers.get("X-Sol-Pilot-Binding")==="unavailable");
    latestBudget.current=nextBudget;
    setBudget(nextBudget);
    setAgentMode(res.headers.get("X-Sol-Agent")==="1");
    setSessionMode(res.headers.get("X-Sol-Conversation")==="1");
    setLayerReady(res.headers.get("X-Sol-Layer-Edit")==="1");
    setMaskReady(res.headers.get("X-Sol-Masked-Edit")==="1");
    setDetailLayoutReady(res.headers.get("X-Sol-Detail-Layout")==="1");
    const appearance=res.headers.get("X-Sol-Appearance")==="1";
    setAppearanceReady(appearance);
    const storage=sessionStorage.getItem(journal) ? sessionStorage : localStorage;
    const saved = storage.getItem(journal);
    let item: SolPosterInput | null = null;
    if (saved) {
      try { item = SolPosterInput.parse(JSON.parse(saved)); }
      catch { storage.removeItem(journal); }
    }
    if (item && values.some(r=>r.mutationId === item.mutationId)) storage.removeItem(journal);
    setPending(item && !values.some(r=>r.mutationId === item.mutationId) ? item : null);
    setRows(values); setReady(true); setError("");
    return values.some(row=>active(row)||["waiting","waiting_canvas","reviewing","editing"].includes(row.returnState??""));
  },[endpoint,journal,props.userId]);
  useEffect(() => {
    const ctrl = new AbortController(); lifetime.current = ctrl;
    return () => { ctrl.abort(); };
  },[]);
  useEffect(() => {
    if (!open || props.activePanel===false) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>|undefined, failures = 0, reading=false, again=false;
    function wake() {
      clearTimeout(timer);
      if(document.visibilityState==="hidden" || ctrl.signal.aborted)return;
      if(reading){again=true;return;}
      void poll();
    }
    async function poll() {
      if(ctrl.signal.aborted || document.visibilityState==="hidden")return;
      reading=true;
      try { const more=await read(ctrl.signal); failures=0; if(more && !ctrl.signal.aborted)timer=setTimeout(wake,2500); }
      catch (e) {
        if (ctrl.signal.aborted) return;
        setReady(false);setBudget(null);setLayerReady(false);setDetailLayoutReady(false);
        setError(errorText(e));
        if (e instanceof HistoryError && [401,403,404,409].includes(e.status)) {
          setRows([]);
          setOlder([]); setHistoryEnd(false);
          setPending(null);
          return;
        }
        if (++failures < 4) timer = setTimeout(wake,1500 * 2 ** failures);
      }finally{reading=false;if(again && !ctrl.signal.aborted){again=false;wake();}}
    }
    function reopen(){
      if(document.visibilityState==="visible"){setOlder([]);setHistoryEnd(false);}
      wake();
    }
    document.addEventListener("visibilitychange",reopen);window.addEventListener("focus",reopen);window.addEventListener("pageshow",reopen);
    wake();
    return () => { ctrl.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange",reopen);window.removeEventListener("focus",reopen);window.removeEventListener("pageshow",reopen); };
  },[read,open,refresh,props.activePanel]);

  function requireWholeImageEdit(){
    const reason=pilotActionUnavailableReason(latestBudget.current,"edit");
    if(reason)throw new Error(wholeImageEditNotice(reason));
  }
  async function stageSolWork(row:SolPosterReceipt, requestId: string, {instruction,versionId,compare=false}:{instruction?:string;versionId?:string;compare?:boolean}={}) {
    if (!agentMode || !pilotReady || !ready || pending || props.readOnly || row.layerEdit || !workIds(row).includes(requestId)) throw new Error("当前无法在 Sol 中准备改稿。");
    if (compare && (!canInspect || !matchesComparison(row,requestId,versionId) || locked.current))
      throw new Error("当前无法准备这份改稿的视觉对照。");
    if(!compare)requireWholeImageEdit();
    const scope = lifetime.current;
    const attempt=++selectingEdit.current;
    setError("");setNotice("");setResolvingEdit(true);setUnresolvedSelection(compare ? "compare" : "edit");
    try {
      const target = await props.onEditTask(requestId,versionId);
      if (!scope || scope.signal.aborted || attempt!==selectingEdit.current) return;
      if(target.requestId!==requestId || !target.versionId || (versionId && target.versionId!==versionId) || !target.assetId)
        throw new Error("无法确认所选作品的归档版本，请重新读取任务。");
      if(compare) {
        setCompareTarget({...target,briefId:row.id});
        setEditTarget(null);setInspectImage(false);setUnresolvedSelection(null);
        return;
      }
      requireWholeImageEdit();
      const parentId=editParent(row,visibleRows);
      const i=row.deliveries?.indexOf(requestId)??-1;
      const role=posterRoles.find(role=>row.imageSet?.[role]===requestId);
      const title=row.design?.items[i]?.title ?? (role?posterRoleLabels[role]:row.product);
      setCompareTarget(null);setEditTarget({...target,parentId,title});
      desk?.bind([target.shapeId]);
      setUnresolvedSelection(null);
      setAccess("prepare-edit");
      setStartFresh(!parentId);setReuse(false);setSourceChoice(undefined);setInspectImage(false);setIteration(null);
      if (instruction !== undefined && (!desk || latestDraft.current===message)) setMessage(instruction);
      setNotice(parentId?"已选中归档作品，将在原会话里继续改稿。":"已选中较早的归档作品，将为此版本开始新的改稿会话。");
    } catch(error) {
      if(scope && !scope.signal.aborted && attempt===selectingEdit.current) {
        setEditTarget(null);setCompareTarget(null);
        await props.onReadTasks([requestId]).catch(()=>{});
      }
      throw error;
    } finally {if(attempt===selectingEdit.current && !scope?.signal.aborted)setResolvingEdit(false);}
  }
  function archivedVersions(id:string) {
    const task=props.generations.find(t=>t.requestId===id);
    return task ? task.results.map(result=>result.versionId) : [undefined];
  }
  function editButtons(row:SolPosterReceipt, id:string, instruction?:string){
    if(props.readOnly || !ready || !pilotReady || !agentMode || pending)return null;
    const versions=archivedVersions(id);
    if(editUnavailableReason)return versions.length>0 && <span className="ml-2 text-muted-foreground">改图暂不可用 · {editUnavailableReason}</span>;
    return versions.map((version,i)=><button key={version??id} type="button" className="ml-2 underline" disabled={busy || resolvingEdit}
      onClick={()=>void stageSolWork(row,id,{instruction,versionId:version}).catch(error=>setError(errorText(error)))}>
      {versions.length>1?"修改版本 "+(i+1)+" · "+version:"修改这张图"}</button>);
  }
  function compareButtons(row:SolPosterReceipt) {
    const source=comparisonSource(row);
    if(!source || props.readOnly || !ready || !pilotReady || !sessionMode || !agentMode || !canInspect || pending)return null;
    const id=source.requestId;
    const versions=source.versionId?[source.versionId]:archivedVersions(id);
    const label=source.versionId?"准备复核这张改稿":"核对修改前后";
    return versions.map(version=><button key={version??id} type="button" className="ml-2 underline" disabled={busy || resolvingEdit}
      onClick={()=>void stageSolWork(row,id,{versionId:version,compare:true}).catch(error=>setError(errorText(error)))}>
      {label}{versions.length>1 && " · 版本 "+version}</button>);
  }
  const rework=discuss ? undefined : props.rework;
  const reworkSelected=!!rework && props.selectionId===rework.source.shapeId && props.selectionAssetId===rework.source.assetId &&
    props.selectionHash===rework.source.sha256;
  const reworkReady=ready && agentMode && canText && canEdit && reworkSelected && !props.layerSelection &&
    !props.readOnly && !busy && !resolvingEdit && !rows.some(active) && !pending;
  // An explicit archive comparison or return uses its own verified asset and version.
  // Unsent draft references must not grant or veto approval for an unrelated record.
  const channelBlocked=!!desk && (!desk.active || props.activePanel===false ||
    (discuss && (!sessionMode || !agentMode || !!props.layerSelection || !!pending)));
  const deskBlocked=channelBlocked || !!(desk?.stale && !comparisonReady && !reworkSelected);
  const photo=discuss ? props.photoQuestion : undefined;
  const planning=ready && sessionMode && agentMode && access==="suggest" && !pending && !inspiration &&
    !props.layerSelection && !rework && !compareTarget && !editTarget && !photo && followUp.kind==="plan";
  const inherited=(!startFresh && latest) || undefined;
  const selectedReference=!startFresh && !!sourceChoice;
  const restricted=inspectImage || selectedReference || !!inherited?.inspiration;
  const deepIssue=!methodsReady || !methodPlan ? "本项目暂未开放 Omni 方法研究，请选择自动研究或独立创作。" :
    inherited?.references ? "上轮已指定参考范围，请从新需求开始深度研究。" : undefined;
  const priorResearch=inherited && (inherited.methodAccess || inherited.inspiration || inherited.memoryEvidence?.length ||
    (inherited.references && !inherited.references.currentOnly));
  const researchIssue=!planning ? undefined : researchMode!=="auto" && restricted ?
    "指定参考与看图有单独的使用范围。请先取消勾选或从新需求开始，或切回自动研究。" :
    researchMode==="deep" ? deepIssue : researchMode==="independent" && priorResearch ?
    "上一轮引用了案例、方法或设计记忆。独立创作需从新需求开始，保留当前输入。" : undefined;
  const research:ResearchSettings | undefined=planning && !standalone && (!restricted || researchMode!=="auto") ?
    {value:researchMode, disabled:!!input.readOnly || busy, deepIssue, fallback:methodFallback, onChange:chooseResearch} : undefined;
  const researchNote=planning && (researchIssue || (standalone ? "已填入你的选择。新需求独立构思，清空草稿可退出。" :
    research && (!methodsReady || !methodPlan) && researchMode==="auto" ?
      (methodFallback ? "Omni 暂未开放，本次不检索实时方法。" : "Omni 暂未开放，服务异常时请手动选择独立创作。") : undefined));
  const photoMatches=!!photo && !desk?.stale && !props.layerSelection && photo.shapeId===props.selectionId &&
    photo.hash===props.selectionHash && photo.assetId===props.selectionAssetId && photo.revision===props.canvasRevision;
  const canReviewPhoto=photoMatches && ready && !input.readOnly && !busy && !deskBlocked && canInspect && pilotReady &&
    !pending && !rows.some(active) && !props.rework && !resolvingEdit && !unresolvedSelection;
  async function sendPreparedRequest(request:SolPosterInput, scope:AbortController,epoch:number,photoOnly=false) {
    if(epoch!==panelEpoch.current || (request.conversation?.detailSelection ? channelBlocked : deskBlocked) || (discuss && request.conversation?.access!=="review"))
      throw new Error("会话或选区已切换，请核对当前需求后再发送。");
    // Research notes and exact case references remain in the originating tab,
    // including while the HTTP result is uncertain.
    const storage=request.conversation?.inspiration ? sessionStorage : localStorage;
    storage.setItem(journal,JSON.stringify(request)); setPending(request);
    const res = await fetch(endpoint, { method:"POST", headers:{ "Content-Type":"application/json","X-Novart-User":props.userId,
      ...(request.conversation?.inspiration && {"X-Sol-Inspiration":"1"}) },
      body: JSON.stringify(request), signal: AbortSignal.any([scope.signal,AbortSignal.timeout(12000)]) });
    const data = await res.json();
    if (scope.signal.aborted) return;
    if (!res.ok) {
      if ([400,401,403,404,409,413,422,429].includes(res.status)) { storage.removeItem(journal); setPending(null); }
      throw new Error(data.error || "提交结果未知，可刷新核对。");
    }
    const row = SolPosterReceipt.parse(data);
    revision.current++; setRows(old=>[row,...old.filter(r=>r.id!==row.id)]);setInspectImage(false);
    storage.removeItem(journal); setPending(null);setCompareTarget(null);setEditTarget(null);setRefresh(v=>v+1);
    if (photoOnly) {
      if (epoch===panelEpoch.current) props.onEndPhotoQuestion?.(true);
    } else if (request.reworkReview) props.onCloseRework?.();
    else if (!request.conversation?.compareEditFor && !request.conversation?.detailSelection) {
      if(!desk || (epoch===panelEpoch.current && !pending && latestDraft.current===message)){setMessage("");setLocalResearch(undefined);}
      if(!desk || epoch===panelEpoch.current){
        setSourceChoice(undefined);setAudience("");setReuse(false);setStartFresh(false);
      }
    }
  }
  async function submit(confirmPhoto=false) {
    const epoch=panelEpoch.current;
    const scope = lifetime.current;
    if (confirmPhoto ? !canReviewPhoto : !!photo) return;
    if (!scope || scope.signal.aborted || locked.current || input.readOnly || !ready || resolvingEdit || unresolvedSelection || deskBlocked || researchIssue) return;
    locked.current = true; setBusy(true); setError("");
    try {
      if (confirmPhoto && photo) {
        const prepared=await props.prepare();
        if(scope.signal.aborted)return;
        if(epoch!==panelEpoch.current || prepared.documentRevision!==photo.revision ||
          prepared.target.shapeId!==photo.shapeId || prepared.target.assetSha256!==photo.hash)
          throw new Error("选区或图片版本已变化，请回到画布重新确认。");
        if(localStorage.getItem(journal) || sessionStorage.getItem(journal))throw new Error("还有待确认的请求，请先读取原记录。");
        // No history, edit instructions, style, inherited target or generation grant.
        await sendPreparedRequest(SolPosterInput.parse({
          target:prepared.target,documentRevision:prepared.documentRevision,contextRevision:prepared.contextRevision,
          mutationId:crypto.randomUUID(),conversation:{access:"review",inspectImage:true,message:photo.message.trim()},
        }),scope,epoch,true);
        return;
      }
      if (inspiration && !pending && !rework) {
        if (discuss || props.layerSelection || !agentMode || !sessionMode || compareTarget || editTarget ||
          inspectImage || access!=="suggest" || !message.trim())
          throw new Error("请在设计方案中单独发送灵感参考，或先移除本次参考。");
        const prepared=await props.prepare();
        if (scope.signal.aborted) return;
        if (prepared.target.shapeId!==props.selectionId || prepared.target.assetSha256!==props.selectionHash ||
            latestDraft.current!==message) throw new Error("选区或草稿已变化，请核对后再发送。");
        await sendPreparedRequest(SolPosterInput.parse({target:prepared.target,documentRevision:prepared.documentRevision,
          contextRevision:prepared.contextRevision,mutationId:crypto.randomUUID(),
          conversation:{access:"suggest",message:message.trim(),inspiration,researchId:desk?.researchId}}),scope,epoch);
        return;
      }
      if (rework && !pending) {
        if (!reworkReady) throw new Error("请核对原稿、会话和试点能力后再准备返工。");
        requireWholeImageEdit();
        const prepared=await props.prepare();
        if (scope.signal.aborted) return;
        if (prepared.target.shapeId!==rework.source.shapeId || prepared.target.assetSha256!==rework.source.sha256)
          throw new Error("画布上的返工底图已变化，请重新核对原稿。");
        const {requestId,versionId,outputSha256,revision:reviewRevision}=rework;
        await sendPreparedRequest(SolPosterInput.parse({...prepared,mutationId:crypto.randomUUID(),
          reworkReview:{requestId,versionId,outputSha256,revision:reviewRevision},
          conversation:{access:"prepare-edit",parentId:rework.resumeBriefId,message:rework.reason},
          ...(rework.resumeStyleAssetId && {styleAssetId:rework.resumeStyleAssetId})}),scope,epoch);
        return;
      }
      if (pending?.reworkReview) { await sendPreparedRequest(pending,scope,epoch); return; }
      if(preparingWholeImageEdit)requireWholeImageEdit();
      const last=rows[0];
      if (props.layerSelection && (!canPrepareLayer || (pending ? !pendingTargetMatches : !message.trim())))
        throw new Error("请在图层列表选中要修改的单个图层，并确认当前可准备图层改稿。");
      const comparison=pending || props.layerSelection ? null : compareTarget;
      if(comparison && !comparisonReady)throw new Error("视觉对照的作品、版本或额度已变化，请重新选择修改稿。");
      if (followUp.kind === "choose-delivery") throw new Error(last?.deliveries
        ? "请在要改的作品旁点「修改这张图」，确认具体版本。"
        : "当前方案没有可选的组稿。请先读取作品进度，或在已有作品旁点「修改这张图」。");
      if (editTarget && requestedDelivery && (requestedDelivery.kind!=="edit-delivery" || requestedDelivery.requestId!==editTarget.requestId))
        throw new Error("需求里指定的作品与已选版本不一致，请在要改的作品旁点「修改这张图」。");
      if (followUp.kind !== "plan" && last) {
        if (followUp.kind === "edit-delivery") {
          const inSet = props.generations.some(task=>last.deliveries?.includes(task.requestId) &&
            task.results.some(image=>image.assetId===props.selectionAssetId && image.assetSha256===props.selectionHash));
          if (props.selectionId && !lastForProduct && !inSet) throw new Error("选区已变化，请在要改的作品旁点「修改这张图」。");
          await stageSolWork(last,followUp.requestId,{instruction:message.trim()});
          return;
        }
        if (followUp.kind === "stop") {
          setNotice(stoppableBriefId === last.id
            ? "请在当前会话旁点「终止这项设计任务」。若只想取消一张图，请在相应作品旁点「取消排队」。"
            : "请在目标简报旁点「撤回方案并取消排队项」，或在某张图旁点「取消排队」。");
          return;
        }
        if (followUp.kind === "status") {
          await props.onReadTasks(last.deliveries ?? (last.imageSet ? Object.values(last.imageSet) : last.imageRequestId ? [last.imageRequestId] : []));
          if (!scope.signal.aborted) { setRefresh(v => v + 1); setNotice("已读取当前方案与作品进度。"); } return;
        }
        if (followUp.kind === "clarify") throw new Error("请点明要改外观图、场景图还是卖点图；也可以在对应任务旁点「修改这张图」。");
        if (followUp.kind === "edit" && last.imageSet) {
          const inSet=props.generations.some(task=>Object.values(last.imageSet!).includes(task.requestId) &&
            task.results.some(image=>image.assetId===props.selectionAssetId));
          if (props.selectionId && !lastForProduct && !inSet) throw new Error("选区已变化，请在目标方案的作品旁点「修改这张图」。");
          await stageSolWork(last,last.imageSet[followUp.role],{instruction:message.trim()});
          return;
        }
      }
      const prior=savedDirection ?? (last && !last.withdrawnAt && !stale(last)?last.result?.choices:undefined);
      const carry=reuse && !standalone?prior:undefined;
      if(!props.layerSelection && !comparison && reuse && !standalone && !carry)throw new Error("原构图已失效，请重新选择。");
      if(!props.layerSelection && editTarget?.parentId && !startFresh && editTarget.parentId!==last?.id)throw new Error("会话已有新版本，请重新选择要改的作品。");
      if(!props.layerSelection && editTarget?.parentId && !startFresh && selectedStyleId && !props.styleOptions.some(style=>style.assetId===selectedStyleId))
        throw new Error("原会话的风格参考已变化，请核对项目资料，或为这个版本开始新的改稿会话。");
      if(!props.layerSelection && question && !startFresh && !pending && !editTarget && !comparison && (asksAudience?!audience.trim():!message.trim()))
        throw new Error(asksAudience?"请补充受众后继续。":"请在设计需求中回答 Sol 的问题。");
      const locate=inspectImage && access==="prepare-edit" && locateEditRegion;
      if(!pending && !comparison && locate && !maskReady)throw new Error("当前选区改图能力不可用，请刷新试点状态。");
      const request = pending ?? SolPosterInput.parse({ ...await props.prepare(), mutationId: crypto.randomUUID(),
        ...(props.layerSelection ? {conversation:{access:"prepare-edit",message:message.trim()}} :
          comparison ? {conversation:{access:"review",inspectImage:true,compareEditFor:comparison.briefId,message:comparisonRequest}} : {
          ...(selectedStyleId && {styleAssetId: selectedStyleId}),
          ...(sessionMode && {conversation:{...(agentMode && {access:nativeCanvas?"prepare-edit":access,...(nativeCanvas ? {nativeCanvasOnly:true} : inspectImage ? {inspectImage:true} : {}),
            ...(planning && !restricted && {researchMode}),
            ...(locate && {locateEditRegion:true})}),message:message.trim() || (sourceChoice ? "按选定的资料更新简报。" : "为选中的商品规划一张推广海报。"),
            parentId:startFresh ? undefined : editTarget?editTarget.parentId:nativeCanvas?lastForProduct?.id:last?.id, reference:startFresh?undefined:sourceChoice, direction:carry, audience:asksAudience && !startFresh ? audience.trim() || undefined : undefined}}),
        }) });
      if (scope.signal.aborted) return;
      if(request.conversation?.inspectImage && (epoch!==panelEpoch.current || props.activePanel===false ||
         request.target.shapeId!==props.selectionId || request.target.assetSha256!==props.selectionHash))
        throw new Error("审稿范围已变化，请核对原任务与当前选区。");
      const pinned = comparison ?? (!pending && access==="prepare-edit" ? editTarget : null);
      if (pinned && (request.target.shapeId!==pinned.shapeId || request.target.assetSha256!==pinned.assetSha256 || props.selectionAssetId!==pinned.assetId))
        throw new Error("画布选区或图片版本已变化，请重新选择作品。");
      if(!props.layerSelection && request.conversation?.access==="prepare-edit" && !request.conversation.nativeCanvasOnly)requireWholeImageEdit();
      await sendPreparedRequest(request,scope,epoch);
    } catch(e) { if (!scope.signal.aborted) setError(errorText(e)); }
    finally { locked.current=false; if (!scope.signal.aborted) setBusy(false); }
  }
  async function confirmAppearance(row: SolPosterReceipt, set=false) {
    const scope = lifetime.current;
    if (!scope || scope.signal.aborted || locked.current || !canProduce(row,set)) return;
    const epoch=panelEpoch.current;
    locked.current = true; setBusy(true); setError("");
    try {
      const grant=iteration?.briefId===row.id?{index:iteration.index,change:iteration.change.trim(),preserve:iteration.preserve.trim(),maxVision:iteration.checkAfter?2:1,maxEdits:1}:undefined;
      const input = SolPosterConfirm.parse({ ...await props.prepare(), ...(agentMode && {returnResult:!!grant || returnFor===row.id,...(grant && {iteration:grant})}),action: set ? "confirm-set" : "confirm-appearance", briefId: row.id });
      if (scope.signal.aborted) return;
      if(epoch!==panelEpoch.current || props.activePanel===false)throw new Error("画布或选区已切换，请重新确认出图。");
      const response = await fetch(endpoint, { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Novart-User": props.userId },
        body: JSON.stringify(input), signal: AbortSignal.any([scope.signal, AbortSignal.timeout(20000)]) });
      const data = await response.json();
      if (scope.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || "暂时无法确认，请刷新简报记录。");
      const tasks=set ? z.object({requests:z.array(StudioGenerationView).length(row.design?.items.length ?? 3)}).parse(data).requests : [StudioGenerationView.parse(data)];
      const imageSet=set && !row.design ? SolImageSet.parse({appearance:tasks[0]!.requestId,scene:tasks[1]!.requestId,detail:tasks[2]!.requestId}) : undefined;
      revision.current++;
      setRows(current=>current.map(item=>item.id===row.id ? {...item,...(row.design?{deliveries:tasks.map(t=>t.requestId)}:{imageRequestId:tasks[0]!.requestId,imageSet})} : item));
      tasks.forEach(task=>props.onGeneration(task));setIteration(null);setReturnFor(null);setRefresh(v=>v+1);
    } catch (e) {
      if (!scope.signal.aborted) setError(e instanceof Error && e.name === "TimeoutError" ? "确认回执超时，请刷新记录核对。" : errorText(e));
    } finally { locked.current = false; if (!scope.signal.aborted) setBusy(false); }
  }
  async function approveEdit(row:SolPosterReceipt,mask?:string){
    const scope=lifetime.current;
    if (!scope || scope.signal.aborted || locked.current || !canApproveEdit(row)) {
      if(mask)throw new Error("修改建议或当前画布已变化，请重新核对。");
      return;
    }
    locked.current=true;setBusy(true);setError("");
    try{
      const epoch=panelEpoch.current;
      const prepared=await props.prepare(mask ? row.target : undefined);
      if(epoch!==panelEpoch.current || props.activePanel===false)throw new Error("画布或选区已切换，请重新确认改图。");
      if(scope.signal.aborted)throw new Error("项目已切换，请重新核对修改建议。");
      if(!row.layerEdit)requireWholeImageEdit();
      if (row.layerEdit) setSubmittedLayers(ids=>[...ids,row.id]);
      const body=SolConfirmEdit.parse({...prepared,returnResult:!row.layerEdit && returnFor===row.id,action:"confirm-edit",briefId:row.id,mask});
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","X-Novart-User":props.userId,
        ...(mask && {"X-Sol-Masked-Edit":"1"})},body:JSON.stringify(body),signal:AbortSignal.any([scope.signal,AbortSignal.timeout(20000)])});
      const data=await response.json();
      if(!response.ok) {
        if (row.layerEdit && [400,401,403,404,422,429].includes(response.status)) setSubmittedLayers(ids=>ids.filter(id=>id!==row.id));
        throw new Error(data.error || "改稿提交结果未知，请刷新记录。");
      }
      const task=StudioGenerationView.parse(data);
      if(scope.signal.aborted)return;
      revision.current++;
      setRows(current=>current.map(item=>item.id===row.id ? {...item,editRequestId:task.requestId} : item));
      props.onGeneration(task);setRefresh(v=>v+1);
    }catch(e){if(!scope.signal.aborted)setError(errorText(e));if(mask)throw e;}
    finally{locked.current=false;if(!scope.signal.aborted)setBusy(false);}
  }
  async function paintEdit(row:SolPosterReceipt){
    const instruction=row.review?.editInstruction;
    if(!props.onPaintEdit || !maskReady || !instruction || locked.current || props.maskOpen || !canApproveEdit(row))return;
    locked.current=true;setBusy(true);setError("");
    const epoch=panelEpoch.current;
    try {
      await props.onPaintEdit(row,instruction,async mask=>{
        if(epoch!==panelEpoch.current)throw new Error("本轮授权或画布已变化，请重新打开蒙版并确认。");
        await approveEdit(row,mask);
      });
    }
    catch(e){setError(errorText(e));}
    finally{locked.current=false;setBusy(false);}
  }
  function canPlaceDetail(row:SolPosterReceipt){
    return !channelBlocked && detailLayoutReady && !props.readOnly && ready && !busy && !row.withdrawnAt && !row.sessionStopped && !stale(row) && !row.conversation?.question &&
      row.status==="SUCCEEDED" && row.planningRecord?.skill==="product-detail/v1" &&
      !!row.design && row.deliveries?.length===row.design.items.length;
  }
  async function suggestDetailLayout(row:SolPosterReceipt,indices:number[],goal:string) {
    const scope=lifetime.current;
    if(!scope || scope.signal.aborted || locked.current || pending || rows.some(active) || !canText || !agentMode || !canPlaceDetail(row))return;
    locked.current=true;setBusy(true);setError("");setNotice("");
    try{
      const epoch=panelEpoch.current;
      const prepared=await props.prepare(row.target);
      if(scope.signal.aborted)return;
      await sendPreparedRequest(SolPosterInput.parse({...prepared,mutationId:crypto.randomUUID(),conversation:{
        access:"prepare-edit",nativeCanvasOnly:true,detailSelection:{briefId:row.id,indices},
        message:goal || "请根据这些已选模块的实际布局，建议对齐或等距分布方式，并说明理由。如果已经合适，可以说明现状。"
      }}),scope,epoch);
    }catch(e){if(!scope.signal.aborted)setError(errorText(e));}
    finally{locked.current=false;if(!scope.signal.aborted)setBusy(false);}
  }
  function detailPageControls(row: SolPosterReceipt) {
    if (row.planningRecord?.skill !== "product-detail/v1" || row.withdrawnAt || !row.design) return null;
    const moduleCount = row.design.items.length;
    const page = props.checkDetailPage(row.id, moduleCount);
    const problems = page ? solDetailPageIssueText(page) : "";
    return <>
      {page && <button type="button" className="mr-2 underline" disabled={!!problems || !props.canDownloadDetailPage}
        onClick={() => void props.onDownloadDetailPage(row.id, moduleCount).catch(e => setError(errorText(e)))}>导出这份详情页 PNG</button>}
      {problems && <p role="status">详情页暂不能导出 · {problems}。{!!page?.blocked.length && "请检查这些对象的显示状态和位置。"}</p>}
      {row.deliveries && detailLayoutReady && !props.readOnly && <>
        {(!page || page.missing.length > 0) && <button type="button" className="ml-2 underline" disabled={!canPlaceDetail(row)} onClick={() => void applyCanvas(row, "detail")}>
          {page ? "从本单归档补回缺件" : "将已归档模块排成可编辑详情页"}
        </button>}
        {page && !problems && moduleCount>=2 && <SolDetailLayoutControls key={row.id+"/"+props.canvasRevision}
          titles={row.design.items.map(item=>item.title)} disabled={!canPlaceDetail(row)}
          onSuggest={agentMode && canText && !pending && !rows.some(active) ? (indices,goal)=>void suggestDetailLayout(row,indices,goal) : undefined}
          onConfirm={layout=>void applyCanvas(row,"detail-layout",layout)}/>}
        {page && props.onEditDetailTitle && <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="编辑详情页标题">
          {row.design.items.map((_, index) => <button key={index} type="button" className="rounded border border-border px-2 py-1"
            onClick={() => { try { props.onEditDetailTitle?.(row.id, index); } catch (e) { setError(errorText(e)); } }}>
            编辑第 {index + 1} 屏标题</button>)}
        </div>}
      </>}
    </>;
  }
  async function applyCanvas(row:SolPosterReceipt, kind:"detail"|"layer"|"detail-layout",layout?:z.infer<typeof SolDetailLayout>,proposal?:SolPosterReceipt) {
    const scope=lifetime.current;
    const allowed=kind!=="layer" ? (proposal ? detailLayoutReady && ready && !busy && !props.readOnly && !proposal.withdrawnAt && !proposal.sessionStopped && !stale(proposal) && proposal.status==="SUCCEEDED" && proposal.id===latest?.id : canPlaceDetail(row)) : row.id===latest?.id && canConfirm(row);
    if(!scope || scope.signal.aborted || locked.current || !allowed || channelBlocked)return;
    locked.current=true;setBusy(true);setError("");setNotice("");
    try {
      const epoch=panelEpoch.current;
      const prepared=await props.prepare(kind!=="layer" ? row.target : undefined);
      if(scope.signal.aborted)return;
      if(desk && epoch!==panelEpoch.current)throw new Error("画布或会话已切换，请重新核对。");
      if(proposal && proposal.documentRevision!==prepared.documentRevision)throw new Error("画布已更新，请基于当前模块重新准备排版。");
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","X-Novart-User":props.userId},
        body:JSON.stringify({...prepared,action:"prepare-canvas",briefId:proposal?.review?.detailLayoutProposal?.briefId??row.id,...(layout && {detailLayout:layout}),...(proposal && {layoutProposalId:proposal.id})}),signal:AbortSignal.any([scope.signal,AbortSignal.timeout(15000)])});
      const value=await response.json();
      if(!response.ok)throw new Error(value.error || "无法读取画布操作。");
      if(scope.signal.aborted)return;
      if(desk && epoch!==panelEpoch.current)throw new Error("画布或会话已切换，请重新核对。");
      const command=SolCanvasCommand.parse(value);
      if(command.kind!==kind || (command.kind==="detail-layout" && (!layout || layout.mode!==command.layout.mode || layout.indices.join()!==command.layout.indices.join())))throw new Error("画布操作已变化，请重新读取方案。");
      const original=proposal?.review?.detailLayoutProposal;
      const savedRevision=await props.onApplyCanvas(original ? {...row,id:original.briefId} : row,command,prepared.documentRevision);
      if(!scope.signal.aborted && typeof savedRevision==="number")setApplied({id:row.id,revision:savedRevision});
      if(!scope.signal.aborted)setNotice(command.kind==="detail"?"详情页已保存，可分别编辑标题、移动或替换模块图。":command.kind==="detail-layout"?(typeof savedRevision==="number"?"所选模块的排版已保存。":"这些模块已经符合所选排版。"):"图层修改已保存。");
    } catch(e){if(!scope.signal.aborted)setError(errorText(e));}
    finally{locked.current=false;if(!scope.signal.aborted)setBusy(false);}
  }
  function canConfirm(row:SolPosterReceipt){
    return !channelBlocked && !row.withdrawnAt && !row.sessionStopped && !stale(row) && !row.conversation?.question && !props.readOnly && ready && !busy && !resolvingEdit && !unresolvedSelection && !pending && !compareTarget && !message.trim() && !reuse && !startFresh && !sourceChoice &&
      props.selectionId===row.target.shapeId && props.selectionHash===row.target.assetSha256 && selectedStyleId===(row.styleReference?.assetId??"") &&
      (!row.references || row.references.currentOnly || !!row.references.selected);
  }
  function canApproveEdit(row:SolPosterReceipt) {
    if (!canEdit || props.maskOpen || row.status !== "SUCCEEDED" || row.editRequestId || !canConfirm(row)) return false;
    if (!row.layerEdit) return !props.layerSelection && (returnFor!==row.id || canReturnAfterImage);
    return canPrepareLayer && !submittedLayers.includes(row.id) && matchesSolImageLayer(row.layerEdit, props.selectionId, props.selectionAssetId, props.selectionHash);
  }
  async function applyLayerArchive(row:SolPosterReceipt, versionId:string, assetSha256:string) {
    const scope=lifetime.current;
    if (!scope || scope.signal.aborted || locked.current || props.readOnly || !ready) return;
    locked.current=true;setBusy(true);setError("");setNotice("");
    try {
      const epoch=panelEpoch.current;
      await props.onReplaceLayer(row,versionId,assetSha256,()=>!scope.signal.aborted && epoch===panelEpoch.current);
      if (!scope.signal.aborted) setNotice("已保存选中图层的修改。可在记录里回看原图层。");
    } catch(e) { if (!scope.signal.aborted) setError(errorText(e)); }
    finally { locked.current=false;if (!scope.signal.aborted) setBusy(false); }
  }
  function productionReady(row:SolPosterReceipt){
    return !!((row.result || row.design) && row.status==="SUCCEEDED" && row.conversation && !row.conversation.question &&
      row.goalStatus!=="waiting_user" && row.goalStatus!=="partial" && !row.withdrawnAt && !row.sessionStopped && !stale(row));
  }
  function canProduce(row:SolPosterReceipt,set:boolean){
    if(!canGenerate || !productionReady(row) || !canConfirm(row) || latest?.id!==row.id)return false;
    if(row.design && solGenerationSizeIssue(row.design,row.conversation?.message))return false;
    const count=set?(row.design?.items.length??3):1;
    const alreadyQueued=row.deliveries?.length??(row.imageSet?3:row.imageRequestId?1:0);
    const newImages=count-alreadyQueued;
    if(!pilotActionAvailable(budget,"generate",appearanceReady,newImages))return false;
    const extraText=iteration?.briefId===row.id?2:returnFor===row.id?1:0;
    if(!pilotActionAvailable(budget,"text",pilotReady,newImages+extraText))return false;
    if(iteration?.briefId!==row.id)return true;
    return canIterate && pilotActionAvailable(budget,"vision",false,iteration.checkAfter?2:1)
      && !!iteration.change.trim() && !!iteration.preserve.trim() && iteration.index<count;
  }
  async function readOlder() {
    const scope=lifetime.current, cursor=visibleRows.at(-1)?.id;
    const boundary = historyBoundary.current;
    if (!scope || scope.signal.aborted || locked.current || !cursor) return;
    locked.current=true; setBusy(true);
    try {
      const response=await fetch(endpoint+"?before="+encodeURIComponent(cursor),{headers:{"X-Novart-User":props.userId},cache:"no-store",
        signal:AbortSignal.any([scope.signal,AbortSignal.timeout(10000)])});
      const data=await response.json();
      if (!response.ok) {
        if ([401,403,404].includes(response.status)) { setRows([]); setOlder([]); setReady(false); setDetailLayoutReady(false); }
        throw new Error(data.error || "读取历史方案失败。");
      }
      const page=list.parse(data);
      if (!scope.signal.aborted && historyBoundary.current === boundary) {
        setOlder(previous=>[...previous,...page.filter(row=>!previous.some(p=>p.id===row.id))]); setHistoryEnd(page.length<20);
      }
    } catch(e) { if (!scope.signal.aborted) setError(errorText(e)); }
    finally { locked.current=false; if (!scope.signal.aborted) setBusy(false); }
  }
  async function stop(command: z.infer<typeof SolPosterStop>) {
    const scope=lifetime.current;
    if (!scope || scope.signal.aborted || locked.current || props.readOnly) return;
    locked.current=true; setBusy(true); setError(""); setNotice("");
    try {
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","X-Novart-User":props.userId},
        body:JSON.stringify(command),signal:AbortSignal.any([scope.signal,AbortSignal.timeout(12000)])});
      const data=await response.json();
      if (!response.ok) throw new Error(data.error || "请刷新记录核对取消结果。");
      const updated=SolPosterReceipt.parse(data);
      if (scope.signal.aborted) return;
      revision.current++;
      setRows(current=>current.map(row=>row.id===updated.id?updated:row));
      setOlder(current=>current.map(row=>row.id===updated.id?updated:row));
      setRefresh(v=>v+1);
      setNotice(command.action==="stop-session" ? "设计任务已终止；历史作品仍可查看。" : command.action==="withdraw-brief" ? "方案已撤回。已开始的任务可继续查看，已完成的作品仍可下载。" : "该作品已取消排队。");
      await props.onReadTasks(updated.deliveries ?? (updated.imageSet ? Object.values(updated.imageSet) : updated.imageRequestId ? [updated.imageRequestId] : []));
    } catch(e) { if (!scope.signal.aborted) setError(errorText(e)); }
    finally { locked.current=false; if (!scope.signal.aborted) setBusy(false); }
  }
  function sessionStopButton(briefId: string) {
    if (stoppableBriefId !== briefId) return null;
    return <button type="button" className="py-1 text-destructive hover:underline" disabled={busy}
      onClick={() => void stop({action:"stop-session",briefId})}>终止这项设计任务</button>;
  }
  function layerArchiveControls(row:SolPosterReceipt) {
    const source=row.layerEdit, requestId=row.editRequestId;
    if (!source || !requestId) return null;
    const task=props.generations.find(value=>value.requestId===requestId);
    const output=solLayerArchive(row,task,props.workspaceId,props.projectId);
    const originalUrl=`/api/workspaces/${encodeURIComponent(props.workspaceId)}/assets/${encodeURIComponent(source.assetId)}/raw`;
    const sourceSelected=matchesSolImageLayer(source,props.selectionId,props.selectionAssetId,props.selectionHash);
    const alreadyApplied=output && props.selectionId===source.shapeId && props.selectionAssetId===output.assetId && props.selectionHash===output.assetSha256;
    return <section aria-label="图层改稿归档" className="space-y-1">
      <a className="underline" href={originalUrl} target="_blank" rel="noreferrer">查看修改前的图层</a>
      {output ? <>
        <p>已归档透明图层 · {output.width} × {output.height} · {output.versionId}</p>
        <a className="underline" href={output.url} target="_blank" rel="noreferrer">查看归档图层改稿</a>
        {alreadyApplied ? <p>选中图层已使用此归档版本。</p> : <>
          {!sourceSelected && <p>请在图层列表选中对应的原图层，再应用这份改稿。</p>}
          {!props.readOnly && <button type="button" className="underline" disabled={!ready || busy || !sourceSelected}
            onClick={()=>void applyLayerArchive(row,output.versionId,output.assetSha256)}>确认替换此图层</button>}
        </>}
      </> : <>
        <p>{task?.resultState==="READY" ? "图层身份、尺寸或透明范围尚未核验，原图层仍保留。" : posterTaskLabel(task)}</p>
        <button type="button" className="underline" disabled={busy} onClick={()=>void props.onReadTasks([requestId]).catch(e=>setError(errorText(e)))}>读取图层改稿</button>
      </>}
    </section>;
  }

  const inspirationBlocked=!!inspiration && !pending && !rework && !!(discuss || props.layerSelection || !agentMode || !sessionMode || compareTarget || editTarget);
  const blocked=input.readOnly || !ready || busy || deskBlocked || inspirationBlocked || !!researchIssue || (rework ? !reworkReady : !(props.layerSelection ? maySubmitLayer : maySubmitWork));
  const action=busy ? "提交中…" : rework ? "请 "+assistant+" 准备返工方案" : pending ? "确认上次提交" : props.layerSelection ? "准备图层改稿" : compareTarget ? "确认使用 1 次视觉检查" : followUp.kind==="edit" || followUp.kind==="edit-delivery" ? "准备修改这张图" : followUp.kind==="status" ? "查看本组进度" : followUp.kind==="stop" ? "选择要取消的任务" : followUp.kind==="clarify" || followUp.kind==="choose-delivery" ? "核对修改对象" : agentMode ? "发送给 "+assistant : "生成海报简报";
  const confirm=<button type="button" className={solAction} disabled={blocked} onClick={()=>void submit()}>
         {busy ? <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden/> : <ArrowUp size={15} aria-hidden/>}
    {action}</button>;
  const serviceNotice=<>
      {ready && !pilotReady && <p className="rounded-lg bg-muted p-2 text-muted-foreground">{bindingUnavailable
        ? "试点模型绑定暂不可用。请联系试点管理员核对配置，然后点「刷新记录」查看文字规划、初稿生成、定向改图和视觉检查的可用状态。已有方案仍可查看。"
        : "文字规划尚未启用，可以查看已有方案。"}</p>}
  </>;
        const handoff=rework && <section aria-label="返工交接" className="space-y-2 rounded-xl border border-border bg-background p-3">
        <p>原稿 · {rework.source.versionId ?? "原始素材"} · {rework.source.sha256.slice(0,12)}</p>
        <p>退回稿 · {rework.versionId} · {rework.outputSha256.slice(0,12)}</p>
        <p className="whitespace-pre-wrap break-words">返工原因 · {rework.reason}</p>
        {!reworkSelected && <p role="alert">选区已改变，请选回这份原稿。</p>}
        {pending && <p>上次提交结果待确认，请先处理原请求。</p>}
        <p>提交后 {assistant} 在原会话准备方案。执行改图需要另行确认。</p>
        <button type="button" className="underline" disabled={busy} onClick={props.onCloseRework}>退出返工交接</button>
      </section>;
  const options=<>
        {!desk && research && <label className="block font-medium">灵感研究
          <select className={solField} value={research.value} disabled={research.disabled}
            onChange={event=>research.onChange(event.target.value as ResearchSettings["value"])}>
            {(["auto","deep","independent"] as const).map(mode=>
              <option key={mode} value={mode} disabled={mode==="deep" && !!deepIssue}>{researchLabel[mode]}</option>)}
          </select>
          {deepIssue && <span className="text-xs font-normal text-muted-foreground">{deepIssue}</span>}
        </label>}
        {!desk && researchNote && <p role="status">{researchNote}</p>}
        {standalone ? <p>仅使用自己的设计选择。清空当前输入后可调整研究方式。</p> : <>
        {agentMode && !discuss && !compareTarget && <>
          <label className="block font-medium">这次要 {assistant} 做什么
            <select className={solField} value={access} onChange={e=>{setAccess(e.target.value as typeof access);if(e.target.value==="canvas"){setInspectImage(false);setLocateEditRegion(false);}setEditTarget(null);setUnresolvedSelection(null);}}>
              <option value="suggest">根据需求选择技能</option>{!desk && <option value="review">只看作品，给建议</option>}
              <option value="canvas">调整所选对象的排版与图层</option>
              <option value="prepare-edit" disabled={!!editUnavailableReason}>准备所选作品的改稿，确认后执行</option>
            </select>
          </label>
          {nativeCanvas ? <p>{assistant} 将读取所选对象的位置和样式，使用文字额度准备操作。你可以核对每项修改后一次确认。</p> : editUnavailableReason && <p>{wholeImageEditNotice(editUnavailableReason)}</p>}
        </>}
        <label className="block font-medium">风格参考
          <select className={solField} value={selectedStyleId} onChange={e => setStyleChoice(e.target.value)}>
            <option value="">仅使用商品图</option>
            {props.styleOptions.map(item => <option key={item.assetId} value={item.assetId}>{item.name}</option>)}
          </select>
        </label>
        <button type="button" className="text-left text-accent-deep hover:underline" onClick={props.onOpenProjectMaterials}>在项目资料中添加风格参考</button>
        <div className="grid grid-cols-2 gap-2 [&>details]:min-w-0 [&>details]:rounded-xl [&>details]:bg-muted/60 [&>details]:px-2.5 [&>details]:py-1 [&>details[open]]:col-span-2">
        <SolCaseResearch endpoint={projectApi+"/sol-case-research"} userId={props.userId} readOnly={props.readOnly}/>
        <SolDesignMemory key={journal} endpoint={memoryEndpoint} userId={props.userId} readOnly={props.readOnly}
          product={props.selectionAssetId && props.selectionHash ? {assetId:props.selectionAssetId, assetSha256:props.selectionHash} : undefined}
          onChanged={()=>setRefresh(v=>v+1)}
          proposal={lastForProduct && !lastForProduct.inspiration && !lastForProduct.withdrawnAt && !stale(lastForProduct) ? lastForProduct.review?.recommendation ?? lastForProduct.result?.choices.appearance : undefined}
          onUse={note=>{
            const next=[message.trim(),note].filter(Boolean).join("\n");
            if(next.length>SOL_REQUEST_MAX_LENGTH)throw Error("加入后会超过 "+SOL_REQUEST_MAX_LENGTH+" 字，请先精简本次需求。");
            setMessage(next);
          }}/>
        </div>
        {agentMode && !compareTarget && !nativeCanvas && <label className="flex items-start gap-2 [&>input]:mt-1"><input type="checkbox" disabled={!canInspect && !inspectImage} checked={inspectImage} onChange={e=>setInspectImage(e.target.checked)}/>缺少视觉报告时，允许模型检查本次选中的图片一次</label>}
        {agentMode && !compareTarget && !props.layerSelection && inspectImage && access==="prepare-edit" && (maskReady || locateEditRegion) &&
          <label className="flex items-start gap-2 [&>input]:mt-1"><input type="checkbox" checked={locateEditRegion} onChange={e=>setLocateEditRegion(e.target.checked)}/>让 {assistant} 找到局部修改选区</label>}
        {inspectImage && !canInspect && <p>当前无法执行已选的视觉检查。取消勾选后可继续提交文字需求。</p>}
        {lastForProduct?.references && !startFresh && <fieldset className="min-w-0 space-y-1 rounded-xl border border-border p-2.5"><legend className="px-1 font-medium">参考来源</legend>
          <p>{stale(lastForProduct) ? "原依据已更新或撤回，请重新查找或只用当前资料。" :
            lastForProduct.references.currentOnly ? "上一轮采用当前项目资料。" : lastForProduct.references.candidates.length ? "选择与本次需求相符的来源。" :
            lastForProduct.references.lookupIssue ? referenceLookupNotice[lastForProduct.references.lookupIssue] : "本次未取得可用参考，可以换个线索或只用当前资料。"}</p>
          {!stale(lastForProduct) && lastForProduct.references.candidates.map(c=><label key={c.id} className="flex items-center gap-2">
            <input type="radio" name="sol-reference" checked={(selectedSourceKey??lastForProduct.references?.selected?.id)===c.id}
              onChange={()=>setSourceChoice({kind:c.kind,id:c.id,version:c.version,libraryId:c.libraryId})}/>
            {c.thumbnail && <img alt="" className="h-8 w-8 rounded object-cover" src={c.thumbnail}/>}
            {c.title} · {c.kind==="campaign" ? c.date??"日期待确认" : "灵感案例"}</label>)}
          <label className="flex gap-2"><input type="radio" name="sol-reference" checked={selectedSourceKey==="current-only" || (!selectedSourceKey && lastForProduct.references.currentOnly)}
            onChange={()=>setSourceChoice("current-only")}/>仅用当前项目资料</label>
          {sourceChoice && !props.readOnly && <button type="button" className="text-primary underline disabled:opacity-40" disabled={busy || !!pending}
            onClick={()=>{setSourceChoice(undefined);setError("");setNotice("已清除本次参考选择。可在设计需求里点名案例，继续当前会话。");}}>清除本次参考选择</button>}
        </fieldset>}
        {rows.length > 0 && <label className="flex items-center gap-2"><input type="checkbox" checked={startFresh}
          disabled={!!editTarget && !editTarget.parentId} onChange={e=>{setStartFresh(e.target.checked);if(!e.target.checked)setDeskStart(undefined);}}/>从新需求开始</label>}
        {(savedDirection || (latest?.result && !stale(latest) && !latest.withdrawnAt)) && <label className="flex items-center gap-2"><input type="checkbox" checked={reuse}
          onChange={e=>setReuse(e.target.checked)}/>沿用{savedDirection ? "本项目已记住" : "上一份"}的构图</label>}
        </>}
  </>;
  const selectionStatus=<>
        {compareTarget && <section aria-label="确认视觉对照" className="space-y-2 rounded-xl border border-primary/25 bg-accent-soft p-3">
          <p>本次对照：实际用于改图的原稿与归档修改稿 {compareTarget.versionId}。</p>
          <p>确认后，两张图会一起交给视觉模型，使用 1 次视觉检查。结果供人工核对。</p>
          {(!comparisonSelected || !comparisonCurrent) && <p role="alert">选中的作品或归档记录已变化，请重新从改稿记录选择。</p>}
          {!canInspect && <p role="alert">当前视觉检查额度不可用。</p>}
          <button type="button" className="underline" disabled={busy || !!pending} onClick={()=>{setCompareTarget(null);setError("");}}>取消视觉对照</button>
        </section>}
        {editTarget && <p role="status" className={solNote}>本次改稿对象 · {editTarget.title} · 归档版本 {editTarget.versionId}</p>}
        {unresolvedSelection && !resolvingEdit && <button type="button" className="underline" onClick={()=>{
          setUnresolvedSelection(null);setEditTarget(null);setCompareTarget(null);setError("");
          if(unresolvedSelection==="edit"){setAccess("suggest");if(!desk)setMessage("");}
        }}>{unresolvedSelection==="compare" ? "取消这次视觉对照选择" : "取消这次改稿选择"}</button>}
  </>;
  const followQuestion=<>
        {question && !asksAudience && !startFresh && <p id="sol-brief-question" className={solNote}>{question}</p>}
        {question && asksAudience && !startFresh && <label className="block">{question}
          <input className={solField} value={audience} maxLength={160} onChange={e=>setAudience(e.target.value)}/></label>}
  </>;
  const quotas=(budget || pilotReady) && <SolBudgetSummary value={budget}/>;
  const update=<>
        <button type="button" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground" onClick={()=>{setOlder([]);setHistoryEnd(false);setRefresh(v=>v+1);}}><RefreshCw aria-hidden size={12}/>刷新记录</button>
  </>;
  const messages=<>
      {error && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-destructive">{error}</p>}
      {notice && <p role="status" className={solNote}>{notice}</p>}
      {focusId && ready && !displayRows.some(row=>row.id===focusId) && <p role="status">
        {pinnedReceipt?.error??"正在读取原对话…"}</p>}
  </>;
  const autoReview=<>
      {!discuss && agentMode && latest && !latest.methodAccess && !latest.inspiration && !props.layerSelection && !latest.layerEdit && ((canReturnAfterImage && (canGenerate || canEdit)) || returnFor===latest.id) && !stale(latest) && !latest.withdrawnAt &&
        <label className="flex gap-2"><input type="checkbox" checked={returnFor===latest.id} onChange={e=>setReturnFor(e.target.checked?latest.id:null)}/>确认出图时，让 {assistant} 在结果返回后再审阅一轮（使用本任务文字额度）</label>}
  </>;
  const fetchEarlier=ready && !historyEnd && rows.length===20 && <button type="button" className="underline" disabled={busy} onClick={()=>void readOlder()}>查看更早的方案</button>;
  const records=displayRows.map(row=>{
    const questionText=row.conversation && <p className={desk?"sol-user":"whitespace-pre-wrap rounded-xl bg-muted px-2.5 py-2"}>
      {row.conversation.message}{row.conversation.audience && " · 受众："+row.conversation.audience}</p>;
    const details=<>
        {row.references?.selected && <p>风格依据 · <a className="text-primary underline" target="_blank" rel="noreferrer" href={row.references.selected.url}>{row.references.selected.title}</a>
          {row.references.selected.style.length ? " · "+row.references.selected.style.join("、") : ""}。文案沿用当前项目。</p>}
        {row.styleReference && <p>风格参考 · {row.styleReference.name}</p>}
        {!!row.memoryEvidence?.length && <SolMemoryEvidence key={journal+"/"+refresh} entries={row.memoryEvidence} measured={props.readLayout?.(row.target)}
          endpoint={memoryEndpoint} userId={props.userId} product={row.memoryProduct}/>}
        {!row.withdrawnAt && row.references && !row.references.stale && (row.references.selected || !!row.references.research?.length) &&
          <SolResearchEvidence cases={row.references.research??[]} selected={row.references.selected}/>}
        {row.conversation?.designNotes && row.conversation.designNotes !== row.conversation.message &&
          <details><summary className="cursor-pointer">查看累计设计需求</summary><p className="whitespace-pre-wrap">{row.conversation.designNotes}</p></details>}
        <p className="text-muted-foreground">画布版本 {row.documentRevision} · 项目资料版本 {row.contextRevision}</p>
        <ProductCopyEvidence row={row} openMaterials={props.onOpenProjectMaterials}/>
        {row.planningRecord && <details><summary>查看规划记录</summary>
          <p>{row.planningRecord.planner==="dsh" ? "DSH 会话" : "公司文本模型"} · {row.planningRecord.skills?.join(" → ") || row.planningRecord.skill}</p>
          {row.planningRecord.libraryRevision && <p>技能库版本 {row.planningRecord.libraryRevision.slice(0,12)}</p>}
          {row.planningRecord.lastSequence!==null && <p>会话事件序号 {row.planningRecord.lastSequence} · 模型主动读取工具 {row.planningRecord.toolReads.length} 次</p>}
        </details>}
    </>;
    const sizeIssue=row.design && !row.deliveries && solGenerationSizeIssue(row.design,row.conversation?.message);
    const header=desk ? <div className="sol-answer">
      <SolMark prefs={desk.prefs} size={18}/>
      <div className="min-w-0 flex-1 text-xs text-muted-foreground">
        <button type="button" className="max-w-full truncate hover:underline" title="在画布定位"
          onPointerEnter={()=>desk.highlight(row.target.shapeId)} onPointerLeave={()=>desk.highlight()}
          onClick={()=>desk.locate(row.target.shapeId)}>{row.product} · {row.brand}</button>
      </div>
    </div> : <h4 className="text-[13px] font-semibold">{row.product} · {row.brand}</h4>;
    return <article key={row.id} data-brief-id={row.id} className={desk?"min-w-0 space-y-2 [overflow-wrap:anywhere] focus-visible:outline-primary":solRecord}>
      {desk && questionText}
      {header}
      {!row.methodAccess && !row.withdrawnAt && !stale(row) && !row.sessionStopped &&
        <ResearchStatus mode={row.researchMode} status={row.researchStatus}/>}
      {row.inspiration && !row.withdrawnAt && !stale(row) && <details className={solNote}>
        <summary>指定灵感参考 · {row.inspiration.length} 条 · 仅讨论文字</summary>
        {row.researchIncluded && <p>含已核对引用的研究摘要</p>}
        <SolInspirationList items={row.inspiration}/>
      </details>}
      {desk && row.activity && !stale(row) && !row.withdrawnAt && !row.sessionStopped && !error &&
        <SolWorkProgress activity={row.activity} running={active(row)} expanded={desk.prefs.expanded} reduce={desk.prefs.reduce}/>}
      {row.methodAccess ? <>
        {!desk && questionText}
        <SolMethodReview key={journal+row.id+row.mutationId} row={row} userId={props.userId} endpoint={endpoint}
          independent={researchMode==="independent"}
          prepare={agentMode && sessionMode && methodPlan && methodsReady && !props.readOnly &&
            !props.layerSelection && !rework && !pending && !resolvingEdit && !unresolvedSelection &&
            !editTarget && !compareTarget && !rows.some(active) ? (text)=>{
              if(locked.current || latestDraft.current || inspiration || !props.selectionHash || !props.selectionId || desk?.stale)return;
              setSourceChoice(undefined);setStyleChoice("");setReuse(false);setAudience("");setAccess("suggest");
              setInspectImage(false);setLocateEditRegion(false);setIteration(null);setReturnFor(null);
              setStartFresh(true);setDeskStart(lastBrief.current);setShowAll(false);setFocusId(undefined);setNotice("");
              desk?.bind([props.selectionId]);setMessage(text);chooseResearch("standalone");setComposerOpen(true);
            } : undefined}
          prepareIssue={message || inspiration ? "已保留你的草稿。清空后可填入新需求。" :
            !props.selectionHash || !props.selectionId || desk?.stale ? "请先在画布选中一张已保存的商品图。" : undefined}
          active={open && ready && !busy && !error && props.activePanel!==false && desk?.active!==false} auto={latest?.id===row.id}/>
        {row.withdrawnAt ? <p>方案已撤回</p> : !props.readOnly &&
          <button type="button" disabled={busy} className="underline" onClick={()=>void stop({action:"withdraw-brief",briefId:row.id})}>撤回方案</button>}
        {sessionStopButton(row.id)}
      </> : stale(row)?<>
        {row.memoryHistory
          ? <><p>设计经验已更新。可以回看当时的建议，继续设计时请重新确认。</p>
            <ul className="list-disc pl-4">{row.memoryHistory.map((line,index)=><li key={index}>{line}</li>)}</ul></>
          : <p>{row.memoryStale?"本轮可用的设计经验或对应品牌规范已更新。":"本轮参考资料已更新或撤回。"}请重新查找后继续。</p>}
        {workIds(row).map(id=><button type="button" key={id} onClick={()=>props.onOpenTask(id)}>查看已有作品任务</button>)}
        {row.status==="SUCCEEDED" && !!(row.imageRequestId || row.imageSet || row.deliveries?.length) &&
          <SolGenerationInputAudit key={journal+row.id+"/accepted/"+String(!!row.withdrawnAt || stale(row))} row={row} userId={props.userId} endpoint={endpoint} mode="accepted"/>}
        {sessionStopButton(row.id)}
      </>:<>
        {props.onContinueCanvas && !row.inspiration && row.status==="SUCCEEDED" && row.planningRecord?.planner==="dsh" &&
          row.conversation && !row.sessionStopped && !row.withdrawnAt && !row.layerEdit && !props.readOnly &&
          <button type="button" className="rounded-xl border border-primary/20 bg-accent-soft px-3 py-2 font-medium text-accent-deep hover:border-primary/60" disabled={busy || !!pending || resolvingEdit}
            onClick={()=>props.onContinueCanvas?.(row.id,row.conversation?.message,row.documentRevision)}>在画布中继续</button>}
        {row.goalStatus && <p className="font-medium text-accent-deep">{({waiting_user:"等待你补充或确认信息",partial:"已有建议，目标完成情况待确认",delivered:"已交付本轮设计方案"})[row.goalStatus]}</p>}
        {row.deliveryCount && <p>要求 {row.deliveryCount.requested} 项 · 已列出 {row.deliveryCount.provided} 项</p>}
        {row.returnState && <p>{{waiting:"等待任务回执后继续审阅",waiting_canvas:"等待将归档作品加入画布",reviewing:"正在审阅已授权的作品",editing:"已提交本次定向改图",complete:"本轮自动审阅已结束",queued:"结果已交回 Sol，请查看后续审阅记录",attention:"自动回读已停止，可选中作品继续询问"}[row.returnState]}</p>}
        {row.returnNote && <p>{row.returnNote}</p>}
        {row.iteration && <p>已授权第 {row.iteration.index+1} 张 · 可改 {row.iteration.change} · 保留 {row.iteration.preserve}
          {row.iteration.versionId && " · 归档版本 "+row.iteration.versionId}</p>}
        {row.iteration?.editedVersionId && <p>修改完成的归档版本 · {row.iteration.editedVersionId}</p>}
        {row.iteration?.editRequestId && <button type="button" className="underline" onClick={()=>props.onOpenTask(row.iteration!.editRequestId!)}>查看定向修改结果</button>}
        {row.iteration?.editRequestId && row.iteration.editedVersionId && <>
          <SolIterationComparison grant={row.iteration} tasks={props.generations} onRead={props.onReadTasks}/>
          {row.editAssessment?.automatic?.evidence.map((item,i)=><p key={i}>自动复查 · {item}</p>)}
          {compareButtons(row)}
        </>}
        {row.reworkReview && <div><p>返工来源 · 退回稿 {row.reworkReview.versionId} · 核对修订 {row.reworkReview.revision}</p>
          <button type="button" className="underline" onClick={()=>props.onOpenTask(row.reworkReview!.requestId)}>打开退回稿和原稿对照</button></div>}
        {desk ? <details className="text-xs leading-5 text-muted-foreground" open={desk.prefs.expanded}>
          <summary>资料与操作记录</summary><div className="space-y-2">{details}</div>
        </details> : <>{details}{questionText}</>}
        {row.status==="SUCCEEDED" && !!(row.imageRequestId || row.imageSet || row.deliveries?.length) &&
          <SolGenerationInputAudit key={journal+row.id+"/accepted/"+String(!!row.withdrawnAt || stale(row))} row={row} userId={props.userId} endpoint={endpoint} mode="accepted"/>}
        {!props.readOnly && row.id===latest?.id && !row.withdrawnAt && !stale(row) && !row.deliveries && !row.imageSet && productionReady(row) &&
          <SolGenerationInputAudit key={journal+row.id+"/planned"} row={row} userId={props.userId} endpoint={endpoint} mode="planned"/>}
        {agentMode && (canIterate || iteration?.briefId===row.id) && productionReady(row) && latest?.id===row.id && !row.deliveries && !row.imageSet &&
          <SolIterationPermission row={row} draft={iteration} onChange={setIteration} canCheckAfter={pilotActionAvailable(budget,"vision",false,2)}
            disabled={props.readOnly || !ready || busy || !pilotReady}/>}
        {row.design ? <div className="space-y-2">
          {row.planningRecord?.omittedDesignFields && <p>有 {row.planningRecord.omittedDesignFields} 项额外文字未纳入出图参数，请核对下方各稿。</p>}
          {row.design.rationale && <p className="whitespace-pre-line">{row.design.rationale}</p>}<ol className="list-inside list-decimal space-y-2 marker:font-semibold marker:text-accent-deep">{row.design.items.map((item,i)=>{
          const id=row.deliveries?.[i], task=props.generations.find(t=>t.requestId===id);
          const planned=!id && solGenerationSize(item.ratio);
          const result=task?.resultState==="READY" && task.results.length===1 && task.results[0];
          return <li key={i} className="space-y-1 rounded-xl bg-muted/60 p-2.5"><strong>{item.title}</strong> · {item.ratio}
            {planned && <p>{plannedPixelLabel(planned.requestedSize,planned.sizeSelection.resolutionTier)}</p>}
            {result && <p>实际归档 {result.width} × {result.height} 像素</p>}
            <p>{item.direction}</p>{item.techniques && <p>{item.techniques.length
            ? item.techniques.map(t=>t.ref+" · "+t.imageId+" / "+t.claimId+" · "+t.application).join("；")
            : "本稿没有采用逐图观察。"}</p>}{id && <>
            {posterTaskLabel(task)} · <button type="button" className="underline" onClick={()=>props.onOpenTask(id)}>查看作品</button>
            {editButtons(row,id,row.id===latest?.id && followUp.kind==="choose-delivery" ? message.trim() : undefined)}
            {!props.readOnly && task?.status==="PENDING" && <button type="button" className="ml-2 underline" disabled={busy}
              onClick={()=>void stop({action:"cancel-queued-image",briefId:row.id,role:posterRoles[i]!})}>取消排队</button>}</>}</li>;
          })}</ol>
          {sizeIssue && <p role="alert">{sizeIssue}</p>}
          {detailPageControls(row)}
          {row.deliveries ? <button type="button" className="underline" onClick={()=>void props.onReadTasks(row.deliveries!).catch(e=>setError(errorText(e)))}>读取作品进度</button>
            : canGenerate && row.id===rows[0]?.id && productionReady(row) && <button type="button" className={solAction} disabled={!canProduce(row,true)} onClick={()=>void confirmAppearance(row,true)}>确认生成这 {row.design.items.length} 张图</button>}
           </div> : row.review && (!row.review.comparison || (!active(row) && !row.withdrawnAt)) ? <div><p>{row.planningRecord?.skill==="brand-guidance/v1"?"品牌规范":row.planningRecord?.skill==="design-research/v1"?"创意研究":"作品审阅"}{row.review.versionId ? " · 归档版本 "+row.review.versionId : " · "+row.product}</p>
           <SolEditComparisonResult row={row}/>
           {row.planningRecord?.historicalSkill && <p>续用同会话已核实的技能 · 本轮是文字承接</p>}
           {row.editRegion && <p>{row.editRegion.status==="located" ? assistant+" 选区 · "+row.editRegion.description : "选区待确认 · "+row.editRegion.reason}</p>}
           {row.review.checkedHash && !row.review.comparison && <p>已核验图片 · {row.review.checkedHash.slice(0,12)}</p>}
          {row.review.directions && <ol className="my-2 list-inside list-decimal space-y-2 marker:font-semibold marker:text-accent-deep">{row.review.directions.items.map((item,i)=><li key={i} className="rounded-xl bg-muted/60 p-2.5">
            <strong>{item.draftNumber && "第 "+item.draftNumber+" 稿 · "}{item.title}</strong> · {item.idea}
            {item.techniques?.length ? <ul>{item.techniques.map((technique,j)=><li key={j}>
              {technique.application} · {technique.ref} · {technique.imageId} / {technique.claimId}
            </li>)}</ul> : null}
          </li>)}</ol>}
          {row.review.evidence.length ? row.review.evidence.map((item,i)=><p key={i}>{row.planningRecord?.skill==="brand-guidance/v1"?"已确认规范":"视觉检查"} · {item}</p>) : row.planningRecord?.skill==="design-critique/v1" && <p>这张图暂无可引用的视觉检查结果。</p>}
           <p className="mt-2 whitespace-pre-wrap">{row.review.comparison ? "机器建议" : "建议"} · {row.review.recommendation}</p>
          {row.planningRecord?.skill==="design-research/v1" && row.references && !row.references.research?.length && <div className="grid grid-cols-2 gap-2">{row.references.candidates.map(c=><a key={c.id} href={c.url} target="_blank" rel="noreferrer">
            {c.thumbnail && <img src={c.thumbnail} alt={c.title} loading="lazy"/>}{c.title}<p>{c.style.join("、")}</p></a>)}</div>}
          {!discuss && row.review.detailLayoutProposal && <section aria-label="所选模块的排版方案" className="space-y-1 rounded border p-2">
            <p>第 {row.review.detailLayoutProposal.indices.map(i=>i+1).join("、")} 屏 · 画布版本 {row.documentRevision}</p>
            <button type="button" className="underline" disabled={!detailLayoutReady || props.readOnly || !ready || busy || !!row.withdrawnAt || !!row.sessionStopped || row.id!==latest?.id}
              onClick={()=>{const {indices,mode}=row.review!.detailLayoutProposal!;void applyCanvas(row,"detail-layout",{indices,mode},row);}}>
              确认{{"align-left":"左对齐","align-center":"居中对齐","align-right":"右对齐","distribute-vertical":"垂直等距分布"}[row.review.detailLayoutProposal.mode]}所选模块</button>
          </section>}
          {!discuss && row.review.layerChange && <section aria-label="画布图层修改" className="my-2 space-y-1 rounded border border-border p-2">
            <p className="font-medium">{row.product} · 画布版本 {row.documentRevision}</p>
            {row.review.layerChange.kind==="batch" && <ol className="list-decimal space-y-1 pl-5">
              {row.review.layerChange.changes.map(change=><li key={change.kind}>{layerChangeLabel(change)}</li>)}
            </ol>}
            <p className="text-xs text-muted-foreground">以下操作在一次保存中生效，保留原始素材。</p>
            {applied?.id===row.id && <p role="status">已写入画布版本 {applied.revision}</p>}
            <button type="button" className="font-medium underline" disabled={!canConfirm(row) || row.id!==rows[0]?.id} onClick={()=>void applyCanvas(row,"layer")}>
              确认{layerChangeLabel(row.review.layerChange)}
            </button>
          </section>}
          {row.review.editInstruction && <p>拟修改 · {row.review.editInstruction}</p>}
          {row.review.maskEdge && !row.layerEdit && <p>只在选区内部柔化边缘，保留区保持原样。</p>}
           {row.editRequestId ? (row.layerEdit ? layerArchiveControls(row) : <><button className="underline" onClick={()=>props.onOpenTask(row.editRequestId!)}>打开改稿任务</button>{editButtons(row,row.editRequestId)}{compareButtons(row)}</>) :
            !discuss && row.review.editInstruction && row.id===rows[0]?.id && (row.layerEdit ? (
              submittedLayers.includes(row.id) ? <p>本次改图提交状态待确认，可刷新记录查看。</p> :
              canPrepareLayer && <button type="button" className={solAction} disabled={!canApproveEdit(row)} onClick={()=>void approveEdit(row)}>确认只改此图层一次</button>
            ) : !props.layerSelection && (canEdit
              ? <div className="flex flex-wrap gap-x-3 gap-y-1">
                {maskReady && props.onPaintEdit && <button type="button" className="underline" disabled={!canApproveEdit(row)} onClick={()=>void paintEdit(row)}>
                  手动标记修改区域</button>}
                {row.review.maskEdge && row.editRegion?.status!=="located" && (!maskReady || !props.onPaintEdit) &&
                  <p className="basis-full text-xs text-muted-foreground">这条建议需要选区。选区工具就绪后，可在原稿上标出修改范围。</p>}
                {row.editRegion?.status==="uncertain" && maskReady && props.onPaintEdit &&
                  <p className="basis-full text-xs text-muted-foreground">在原稿上涂抹需要修改的部分，再确认提交。</p>}
                {row.editRegion?.status!=="uncertain" && (!row.review.maskEdge || row.editRegion?.status==="located") && <button type="button" className={solAction} disabled={!canApproveEdit(row)} onClick={()=>void approveEdit(row)}>
                  {row.editRegion?.status==="located"?"确认按 "+assistant+" 选区改图一次":"确认对所选作品改图一次"}</button>}
              </div>
              : editUnavailableReason && <p>改图暂不可用 · {editUnavailableReason}。可查看上方的修改建议。</p>))}
          </div> : row.result ? <><ol className="list-decimal pl-4">
          <li>外观图 · {row.result.choices.appearance}</li><li>场景图 · {row.result.choices.scene}</li>
          <li>卖点图 · {row.result.choices.detail}</li></ol>
          {!discuss && sessionMode && <button type="button" className="underline" onClick={()=>{
            try {sessionStorage.setItem(styleKey,row.id);setRemembered(row.id);setNotice("已保留本项目的构图引用，可在发送需求前选择沿用。");}
            catch{setNotice("此浏览器暂时无法保存构图。");}
          }}>记住这组构图</button>}
          {!!row.result.excludedCopy?.length && <p>本次禁用文案 · {row.result.excludedCopy.join("、")}</p>}
          {row.result.visualRequirements && <p>视觉要求 · {row.result.visualRequirements}</p>}
          {row.conversation?.reusedDirection && <p>已沿用构图，商品与品牌资料取自本次选区。</p>}
          {row.result.rules.map((rule,i)=><p key={i}>{({STRONG:"品牌硬规则",FORBIDDEN:"品牌禁用要求",WEAK:"品牌建议"} as const)[row.result!.ruleStrengths?.[i]!]??"品牌规范"} · {rule}</p>)}
          {row.imageSet && <><p>{posterRoles.every(role=>props.generations.some(t=>t.requestId===row.imageSet![role]))
            ? "已归档 "+posterRoles.filter(role=>props.generations.some(t=>t.requestId===row.imageSet![role] && t.results.length)).length+" / 3 张"
            : <button type="button" className="underline" onClick={()=>void props.onReadTasks(Object.values(row.imageSet!)).catch(e=>setError(errorText(e)))}>读取三张作品的进度</button>}</p>
            <ol className="space-y-1">{posterRoles.map(role=>{
              const id=row.imageSet![role], task=props.generations.find(t=>t.requestId===id);
              return <li key={role}>{posterRoleLabels[role]} · {posterTaskLabel(task)} · <button type="button" className="underline" onClick={()=>props.onOpenTask(id)}>查看任务</button>
                {!props.readOnly && task?.status==="PENDING" && <button type="button" disabled={busy} className="ml-2 underline" onClick={()=>void stop({action:"cancel-queued-image",briefId:row.id,role})}>取消排队</button>}
                {editButtons(row,id)}
              </li>;})}</ol></>}
          {!row.imageSet && row.imageRequestId ? <><button type="button" className="underline" onClick={() => props.onOpenTask(row.imageRequestId!)}>已提交外观图 · 查看任务记录</button>{editButtons(row,row.imageRequestId)}</>
            : !row.imageSet && canGenerate && row.id === rows[0]?.id && productionReady(row) && <button type="button"
              className={solAction}
              disabled={!canProduce(row,false)}
              onClick={()=>void confirmAppearance(row)}>确认简报，生成一张外观图（1:1）</button>}
          {canGenerate && row.id===rows[0]?.id && !row.imageSet && productionReady(row) && <button type="button" className="min-h-10 w-full rounded-xl border border-border px-3 py-2 font-medium disabled:opacity-40" disabled={!canProduce(row,true)} onClick={()=>void confirmAppearance(row,true)}>{row.imageRequestId?"补齐场景图和卖点图（2 张）":"确认生成一组三张（外观、场景、卖点）"}</button>}</>
        : desk && row.activity && active(row) && !row.error && !row.sessionStopped && !row.withdrawnAt ? null
        : <p role="status" className={row.error?"rounded-lg bg-destructive/10 p-2 text-destructive":"text-muted-foreground"}>{row.error ?? (row.status==="RUNNING" ? "正在规划…" : "已排队")}</p>}
      {row.visualReceipts?.map(receipt=><SolVisualReceiptDetails key={receipt.requestId} receipt={receipt}/>)}
        <div className={desk?"flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground":"contents"}>
        {row.withdrawnAt ? <p>方案已撤回</p> : !props.readOnly && (active(row) || row.result || row.design) &&
          <button type="button" disabled={busy} className="underline" onClick={()=>void stop({action:"withdraw-brief",briefId:row.id})}>撤回方案并取消排队项</button>}
          {sessionStopButton(row.id)}
        </div>
      </>}
    </article>;
  });
  if(desk){
    // A plain Enter must never confirm an old request, a two-image inspection or a handoff.
    const explicitAction=!!(rework || compareTarget || pending || (ready && !sessionMode && !props.layerSelection));
    const readyToRetry=pending && !pending.conversation?.inspectImage && !discuss && pendingTargetMatches;
    const placeholder=props.layerSelection ? "描述只改这一层的内容" : discuss ? "希望我从哪些角度看这件作品？"
      : question && !startFresh ? "回答问题或补充你的设计要求" : "描述需求，或继续上一稿…";
    return <section data-sol-brief-panel="" className="sol-channel [&_summary]:cursor-pointer [&_input]:accent-primary [&_.underline]:underline-offset-2 [&_button:disabled]:cursor-not-allowed [&_button:disabled]:opacity-50">
      <div ref={thread} className="sol-thread" aria-label={discuss?"作品讨论":"设计方案"}>
        {(displayRows.length>0 || ready) && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          {boundary>=0 && !showAll ? <button type="button" onClick={()=>setShowAll(true)}>查看之前的对话</button> : fetchEarlier}
          <div className="ml-auto">{update}</div>
        </div>}
        {records}
        {ready && !startFresh && autoReview}
        {messages}
        {serviceNotice}
        {!ready && !error && <p role="status" className="text-xs text-muted-foreground">正在读取设计记录…</p>}
        {ready && !props.name && !props.layerSelection && <p className="text-sm text-muted-foreground">选一张已保存的商品图，再{discuss?"讨论这张图。":"开始设计。"}</p>}
        {ready && discuss && (!sessionMode || !agentMode || props.layerSelection) &&
          <p role="status" className={solNote}>{props.layerSelection?"讨论需要单张作品，请先选中图片。":"只读审阅暂未启用，已有记录仍可查看。"}</p>}
        {ready && !discuss && props.layerSelection && !canPrepareLayer && <p className={solNote}>
          {props.layerSelection==="group"?"请在图层列表中选择一个图层。":"图层改图当前不可用，已有改稿仍可查看。"}</p>}
        {handoff}
        {props.inspirationId && <SolInspirationDraft key={journal+props.inspirationId} id={props.inspirationId}
          selectionKey={JSON.stringify([props.selectionId,props.selectionHash,desk.selected])} active={desk.active && !discuss}
          workspaceId={props.workspaceId} projectId={props.projectId} userId={props.userId} methodsReady={methodsReady && methodPlan}
          ready={ready} hasDraft={!!message.trim() || !!inspiration} hasProduct={!!props.selectionHash && !props.layerSelection}
          blocked={!!(props.readOnly || pending || busy || locked.current || rows.some(active) || rework || !agentMode || !sessionMode || resolvingEdit)}
          insert={(text,references,researchId,method)=>{
            if (locked.current || latestDraft.current.trim() || inspiration) return false;
            setSourceChoice(undefined);setStyleChoice("");setReuse(false);setAudience("");setAccess("suggest");
            setInspectImage(false);setLocateEditRegion(false);setCompareTarget(null);setEditTarget(null);setIteration(null);
            setUnresolvedSelection(null);setStartFresh(true);setDeskStart(lastBrief.current);setShowAll(false);setFocusId(undefined);
            desk.switchMode("plan");desk.bind(desk.selected??[]);desk.setDraft(text,references??null,researchId);
            if(method)chooseResearch(methodsReady && methodPlan?"deep":"independent");
            setComposerOpen(true);return true;
          }}/>}
        {inspiration && !photo && <section className="space-y-2 rounded-xl border border-border p-3 text-xs leading-5">
          <p>{inspirationBlocked ? "请回到设计方案，选中商品后发送，或移除本次参考。" : "仅使用所选案例的文字资料。不会发送图片、生成或改图。"}</p>
          <SolInspirationList items={inspiration}/>
          {desk.researchId && <p>附带已选择的研究摘要，发送时核对全部引用。</p>}
          <button type="button" disabled={busy || !!pending} className="text-accent-deep underline"
            onClick={()=>{desk.setDraft(message,null);setStartFresh(true);}}>{desk.researchId?"移除参考和摘要，保留问题":"移除本次参考，保留文字"}</button>
        </section>}
        {selectionStatus}
        {researchIssue && (priorResearch || inherited?.references) && <button type="button" className="sd-link text-xs" disabled={busy || !!pending}
          onClick={()=>{setStartFresh(true);setSourceChoice(undefined);setStyleChoice("");setReuse(false);}}>从新需求开始，保留当前输入</button>}
        {!rework && !props.layerSelection && sessionMode && !compareTarget && followQuestion}
        {pending && <div role="status" className={solNote}>
          <p>上次提交结果待核对。请先刷新记录，补充内容会留在输入框中。</p>
          {pending.conversation?.inspectImage && <p>原请求含视觉检查，只查询原记录，不重复提交。</p>}
          <details><summary>查看原请求</summary>{pending.conversation?.message}<p className="break-all">{pending.mutationId}</p></details>
        </div>}
        {ready && !discuss && !sessionMode && !props.layerSelection && !pending && !rework &&
          <p className="text-sm">对话尚未启用，可以根据所选素材和已保存的资料规划三张海报。本次不会发送输入框中的文字。</p>}
        {!discuss && explicitAction && (!pending || readyToRetry) && confirm}
      </div>
      {photo ? <section aria-label="确认照片审阅" className="mx-3 mb-4 grid gap-2 rounded-2xl border border-border bg-card p-3 text-xs leading-5">
        <strong className="text-sm">{photoMatches ? "只看所选照片 · "+props.name : "照片或版本已变化"}</strong>
        <p className="max-h-24 overflow-auto whitespace-pre-wrap break-words">{photo.message}</p>
        <p role="status" className="text-muted-foreground">
          {!photoMatches ? "请回画布重新选择，原问题已保留。" : !ready ? "正在核对照片与审阅权限…" :
            pending || rows.some(active) ? "请先核对上一项任务的结果。" :
            !canReviewPhoto && !busy ? "当前暂时无法看图，请检查审阅权限与可用额度。" :
            "使用文字模型和一次视觉检查。只审阅所选原图，不发送整张画布，不改图或生图。"}
        </p>
        <div className="flex gap-2">
          <button type="button" className="sd-link shrink-0 px-2" disabled={busy} onClick={()=>props.onEndPhotoQuestion?.(false)}>返回画布</button>
          <button type="button" className={solAction} disabled={!canReviewPhoto} onClick={()=>void submit(true)}>
            {busy ? "正在提交…" : "确认审阅这张照片"}
          </button>
        </div>
      </section> : <SolComposer desk={comparisonReady && compareTarget ? {...desk, stale:false, ids:[compareTarget.shapeId]} : desk} label="设计需求" placeholder={placeholder} maxLength={SOL_REQUEST_MAX_LENGTH}
        research={research}
        value={message} onChange={value=>{
          desk.setDraft(value,inspiration,desk.researchId);
          if(!value && preference && !inspiration) {
            if(preference==="standalone")setLocalResearch(undefined);
            else chooseResearch(preference);
          }
        }} onSend={()=>void submit()} action={discuss?"只讨论作品":action}
        disabled={blocked || explicitAction || (!message.trim() && !sourceChoice && !audience.trim())}
        busy={busy || rows.some(active)} locked={input.readOnly}
        empty={ready && !displayRows.length && !pending && !rework && !compareTarget}
        notice={researchNote || (inspectImage ? (canInspect?"已允许本次检查所选图片一次":"视觉检查暂不可用，请取消勾选后再发") :
          rows.some(active) && message.trim() ? "补充内容已留在输入框，当前任务不会自动采用。" :
          startFresh ? "新对话，不沿用上一轮要求" : undefined)}
        settings={<div className="space-y-3 text-xs leading-5 [overflow-wrap:anywhere]">
          {!inspiration && !rework && !props.layerSelection && sessionMode && options}
          {quotas}
        </div>}/>}
    </section>;
  }
  return <details ref={disclosure} data-sol-brief-panel="" className="group/brief min-w-0 shrink-0 overflow-auto overscroll-contain rounded-2xl border border-border bg-card text-xs leading-5 [overflow-wrap:anywhere] [&_summary]:cursor-pointer [&_input]:accent-primary [&_.underline]:underline-offset-2 [&_button:disabled]:cursor-not-allowed [&_button:disabled]:opacity-50"
    onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="sticky top-0 z-10 flex cursor-pointer list-none items-center gap-2.5 bg-card px-3 py-2.5 font-semibold group-open/brief:border-b group-open/brief:border-border [&::-webkit-details-marker]:hidden">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-deep"><Sparkles aria-hidden size={16}/></span>
      <span className="text-sm">Sol 设计助手</span>
      <ChevronDown aria-hidden size={15} className="ml-auto shrink-0 text-muted-foreground transition-transform group-open/brief:rotate-180"/>
    </summary>
    {open && <div className="space-y-3 p-3 [&_details>summary]:py-1 [&_details>summary]:font-medium [&_details>summary]:text-muted-foreground">
      <div className="flex items-start gap-2">
        <Crosshair aria-hidden size={14} className="mt-0.5 shrink-0 text-primary"/>
        <p>{props.layerSelection==="group" ? "请在图层列表点选一个图层。" : props.name ? (props.layerSelection ? "选中图层 · " : "当前选中 · ")+props.name : "在画布上选一张已保存的商品图。"}</p>
      </div>
      {serviceNotice}
      <button type="button" className="inline-flex items-center gap-1.5 font-medium text-accent-deep hover:underline" aria-expanded={composerOpen} aria-controls="sol-brief-composer"
        onClick={()=>setComposerOpen(value=>!value)}><History size={13} aria-hidden/>{composerOpen?"收起需求，查看工作记录":"展开需求，继续设计"}</button>
      <div id="sol-brief-composer" hidden={!composerOpen} className="space-y-3">
      {handoff || (props.layerSelection==="layer" ? <label className="block">设计需求
        {ready && !canPrepareLayer && <p>图层改图当前不可用，已有改稿仍可查看。</p>}
        <textarea aria-label="设计需求" className={solField} rows={3} maxLength={SOL_REQUEST_MAX_LENGTH} value={message}
          onChange={e=>setMessage(e.target.value)} placeholder="描述只改这一层的内容，例如把这层配色改暖。"/>
      </label> : !props.layerSelection && (sessionMode ? <>
        {followQuestion}
        <label className="block">
          <span className="flex items-center justify-between gap-2 font-semibold">设计需求<span aria-hidden className="font-normal tabular-nums text-muted-foreground">{message.length}/{SOL_REQUEST_MAX_LENGTH}</span></span>
          <textarea aria-label="设计需求" rows={3} className={solField+" min-h-20 resize-y"} maxLength={SOL_REQUEST_MAX_LENGTH}
          aria-describedby={question && !asksAudience && !startFresh?"sol-brief-question":undefined}
          value={message} onChange={e=>setMessage(e.target.value)} placeholder={question && !asksAudience && !startFresh?"在这里回答 Sol，也可补充新的设计要求":"例如，为新品设计一张夏季海报，保留标志和商品颜色"} /></label>
        {options}
        {selectionStatus}
      </> : <p className="text-muted-foreground">使用素材名称和已保存的项目、品牌资料，规划三张海报。</p>))}
      {quotas}
      {confirm}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
        <h3 className="text-[13px] font-semibold">工作记录</h3>
        {update}
      </div>
      {messages}
      {!displayRows.length && !focusId && !error && <p className="pb-2 text-muted-foreground">
        {ready ? "本项目暂无设计记录。方案、待确认项和作品进度会显示在这里。" : "正在读取设计记录…"}
      </p>}
      {autoReview}
      {records}
      {fetchEarlier}
    </div>}
  </details>;
}
