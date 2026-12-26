"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Check, CircleCheck, Eye, Focus, LoaderCircle, LocateFixed, RefreshCw, Scan, Sparkles } from "lucide-react";
import { SOL_REQUEST_MAX_LENGTH, resolveCanvasEdit, type SolCanvasConstraints, SolCanvasTaskRequest, SolCanvasTaskView, type StudioGenerationView } from "@brandai/contracts";
import type { z } from "zod";
import { useCanvasBrief } from "./useCanvasBrief";
import { variantSizes } from "../../lib/owned-canvas-variants";
import type { OwnedCanvasDocument } from "../../lib/owned-canvas-model";
import { needsTextChoice } from "../../lib/sol-object-choice";
import { compareSolProofs } from "./sol-proof-scenes";
import { SolCompareButton } from "./SolProofDesk";
import { SolCanvasDeliveries } from "./SolCanvasDeliveries";
import { SolVisualReceiptDetails } from "./SolVisualReceiptDetails";
import { frameReviewForDisplay, SolFrameReview } from "./SolFrameReview";
import { SolReviewRepair, reviewRepairs, type ReviewRepair } from "./SolReviewRepair";
import { SolComposer, type SolDesk } from "./SolDesk";
import { SolWorkProgress } from "./SolWorkProgress";
import { SolMark } from "./SolPersonalization";
import { canvasFailure, canvasReceiptJournal, canvasTranscript, previousTaskId, type CanvasTurn } from "./sol-object-chat";
import { imageEditTarget } from "./sol-image-handoff";
import { objectName } from "./sol-desk-draft";

type Props={
  desk?:SolDesk;
  reviewEntry?:{id:string;revision:number;label:string};
  dismissReview?:()=>void;
  onReviewFrame?:(id:string)=>void;
  onRepair?:(repair:ReviewRepair)=>void;
  repairUnavailable?:string;
  onPhotoQuestion?:(id:string,question:string)=>void;
  workspaceId:string;projectId:string;userId:string;readOnly:boolean;revision?:number;
  selectedIds:string[];frameId?:string;
  savedDocument?:OwnedCanvasDocument|null;
  onDelivery?:(plan:NonNullable<SolCanvasTaskView["delivery"]>,revision:number,verify:()=>Promise<void>)=>void;
  source?:{briefId:string;goal?:string;revision?:number};activePanel?:boolean;
  onOpenBrief?:(briefId:string)=>void;
  generations?:z.infer<typeof StudioGenerationView>[];
  onOpenTask?:(requestId:string)=>void;
  onCanvasEmpty?:(empty:boolean)=>void;
  hasImageHistory?:boolean;
  prepare:()=>Promise<{revision:number;selectedIds:string[];frameId?:string}>;
  refresh:(revision:number)=>Promise<void>;
};
const active=(row:SolCanvasTaskView|null)=>row?.status==="PENDING" || row?.status==="RUNNING";
const resumable=(row:SolCanvasTaskView|null)=>row?.status==="SUCCEEDED" || !!(row?.recoveredFrom && row.execution);
const button="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-xs font-medium transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";
const primary="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50";
const starters=[
  ["梳理层级","帮我检查标题、副标题和商品的视觉层级，先给出调整建议。"],
  ["优化间距","找出同组元素间距不一致的地方，保持尺寸，预演调整后的排版。"],
  ["查找标题","找出画布中所有主标题并列出它们的位置，先不修改。"],
] as const;
const messageOf=(error:unknown)=>error instanceof Error?error.message:"无法读取画布任务。";

// This only offers a choice. A question never grants a model permission to
// inspect, generate or edit. Leave mixed requests and explicit edits alone.
export function asksForPhotoFeedback(value:string){
  const text=value.replace(/\s+/gu,"");
  const otherScope=/画布|画框|整套|其他(?:图|照片)|多张|批量|[两三四]张|第.{1,3}[张稿幅]|[只仅]看(?:布局|位置|排版)|不调用|(?:不[要用]?|别)(?:看图|读图|审图)/u;
  const edit=/改(?:图|成|为|一下)|修改|调成|换成|换掉|移[动至到]|挪[动至到]|向[左右上下]|放大|缩小|删除|去掉|裁[切剪]|替换|加上|新增|添加|生成|生图|重做|重绘|预演|执行|保存|导出|抠图|调色/u;
  const command=/(?:优化|调整|改进)(?:一下|下|它|这张)|(?:帮我|请你?|直接|能不能|能否|给我|顺便|然后|再)(?:把.{0,12})?(?:优化|调整|改|修|处理)(?!建议|意见)/u;
  if(otherScope.test(text) || edit.test(text) || command.test(text))return false;
  return /(?:觉得|认为|感觉|哪[些里儿]|什么|有无|有没|怎么|如何|怎样).{0,28}(?:优化|改进|改善|提升|不足|问题|建议|更好|可改)/u.test(text) ||
    /(?:优化|改进|提升|调整).{0,8}(?:建议|意见|空间|地方|余地)|评价|点评|评估|审阅|审稿|给.{0,5}建议/u.test(text) ||
    /(?:图片?|照片|作品|设计|构图|画面|效果|觉得|感觉).{0,12}(?:怎么样|如何|好看吗|合适吗|有问题吗)/u.test(text);
}
const position=(n:number)=>Math.round(n*10)/10;
type ObjectReadback=NonNullable<SolCanvasTaskView["execution"]>["objects"][number];

function changes(before:ObjectReadback,after:ObjectReadback){
  const fields: [keyof ObjectReadback,string][]=[
    ["x","横坐标"],["y","纵坐标"],["width","宽"],["height","高"],["degrees","旋转角度"],
    ["opacity","不透明度"],["size","字号"],["align","对齐"],["weight","字重"],["color","颜色"],["text","文字"],
  ];
  const display=(field:keyof ObjectReadback,value:string|number|undefined)=>{
    if(value===undefined)return "默认";
    if(typeof value!=="number")return value || "空";
    if(field==="degrees")return String(value)+"°";
    return field==="opacity"?`${Math.round(value*10_000)/100}%`:position(value);
  };
  return fields.filter(([field])=>before[field]!==after[field])
    .map(([field,label])=>({field,label,from:display(field,before[field]),to:display(field,after[field])}));
}

class CanvasRejection extends Error {}

/** Display the stored observation only for the render it belongs to. Neither
 * an old raster nor a per-region observation means the current work passed. */
function verifiedCanvasReview(row:SolCanvasTaskView) {
  const {visual,visualReceipt:r}=row;
  return visual?.scope==="rendered_canvas" && visual.revision===row.revision &&
    r?.state==="valid" && r.scope===visual.scope && r.inputSha256===visual.renderSha256 &&
    r.serviceDispatch==="attempted" && r.provider?.requestId===r.requestId && r.provider.dispatch==="attempted";
}

function CanvasFindings({row,revision,expanded}:{row:SolCanvasTaskView;revision?:number;expanded:boolean}) {
  const {visual}=row;
  if(!visual || !verifiedCanvasReview(row))return <p className="text-xs" role="status">整图审稿依据未核实，请查看本轮回执。</p>;
  const isRegion=(text:string)=>/^(?:可见结构有差异|结构待核对|同图结构观察) · 图区 \d+ · /u.test(text);
  const areas=visual.evidence.filter(isRegion), other=visual.evidence.filter(line=>!isRegion(line));
  const current=revision===visual.revision;
  return <section aria-label="整图审稿" className="space-y-2 text-xs leading-5">
    {areas.length>0 && <>
      <strong>{current?"逐稿观察":"历史逐稿观察"} · 版本 {visual.revision}</strong>
      <ul className="space-y-2">{areas.map((text,i)=><li key={i} className="rounded-lg bg-muted px-3 py-2">
        <span className={text.startsWith("可见结构有差异")?"font-medium text-destructive":"font-medium"}>
          {text.split(" · ",2).join(" · ")}
        </span>
        <p>{text.split(" · ").slice(2).join(" · ")}</p>
      </li>)}</ul>
      <p className="text-muted-foreground">{current?"仅对照同一张渲染图中的可见结构。":"此后画布已变化或当前版本未知，请按新版本复核。"}</p>
    </>}
    {!!other.length && <details open={row.status==="FAILED" || expanded} className="space-y-1">
      <summary>视觉审稿 · 版本 {visual.revision}{!current && " · 历史记录"}</summary>
      <ul className="space-y-1">{other.map((value,index)=><li key={index}>{value}</li>)}</ul>
    </details>}
  </section>;
}

async function canvasRequest(endpoint:string,userId:string,body?:object,signal?:AbortSignal,onAvailability?:(paused:boolean,photoRevision?:number)=>void){
  const response=await fetch(endpoint,{method:body?"POST":"GET",cache:"no-store",
    headers:{"Content-Type":"application/json","X-Novart-User":userId},
    ...(body && {body:JSON.stringify(body)}),signal:AbortSignal.any([AbortSignal.timeout(15000),...(signal?[signal]:[])])});
  const result=await response.json();
  if(!signal?.aborted && onAvailability){
    const photo=response.headers.get("X-Sol-Photo-Review");
    if(response.ok)onAvailability(response.headers.get("X-Sol-Canvas-Submit")==="paused",
      photo && /^\d{1,10}$/.test(photo) ? Number(photo) : undefined);
    else if(response.status===403)onAvailability(true);
  }
  if(!response.ok){
    const reason=typeof result?.error==="string"?result.error:"画布任务请求未完成。";
    const refused=response.status===503 && result?.code==="SOL_CANVAS_NOT_SUBMITTED" &&
      body && "action" in body && body.action==="plan-objects" && "mutationId" in body &&
      typeof body.mutationId==="string" && result.mutationId===body.mutationId;
    if(refused || [400,401,403,404,409,413,422].includes(response.status))throw new CanvasRejection(reason);
    throw new Error(reason);
  }
  return SolCanvasTaskView.nullable().parse(result);
}

export function SolObjectPanel({workspaceId,projectId,userId,readOnly,revision,savedDocument,onDelivery,reviewEntry,dismissReview,onReviewFrame,onRepair,repairUnavailable,onPhotoQuestion,selectedIds,frameId,prepare,refresh,source,activePanel=true,onOpenBrief,generations,onOpenTask,onCanvasEmpty,hasImageHistory,desk}:Props){
  const base="/api/workspaces/"+encodeURIComponent(workspaceId)+"/projects/"+encodeURIComponent(projectId)+"/sol-poster-brief";
  const [row,setRow]=useState<SolCanvasTaskView|null>(null);
  const [latestPhoto,setLatestPhoto]=useState<number>();
  const [localMessage,setLocalMessage]=useState("");
  const message=desk?.draft??localMessage, setMessage=desk?.setDraft??setLocalMessage;
  const latestDraft=useRef({value:message,set:setMessage});
  useLayoutEffect(()=>{latestDraft.current={value:message,set:setMessage};});
  const journal=useCallback(()=>canvasReceiptJournal(window.sessionStorage,{workspaceId,projectId,userId}),[workspaceId,projectId,userId]);
  const currentRow=useRef(row);
  useLayoutEffect(()=>{currentRow.current=row;},[row]);
  const unresolved=useRef<string|undefined>(undefined);
  const ownedTurn=useRef<string|undefined>(undefined);
  const dismissed=useRef<string|undefined>(undefined);
  const seenReset=useRef(desk?.reset);
  const [kept,setKept]=useState<string>();
  const [history,setHistory]=useState<CanvasTurn[]>([]);
  const thread=useRef<HTMLDivElement>(null);
  const atEnd=useRef(true);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const [historyError,setHistoryError]=useState("");
  const query=useRef<AbortController|undefined>(undefined);
  const composer=useRef<HTMLTextAreaElement>(null);
  const [visual,setVisual]=useState(false);
  const [submissionPaused,setSubmissionPaused]=useState(false);
  const [constraints,setConstraints]=useState<SolCanvasConstraints>();
  const [busy,setBusy]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState("");
  const [withdrawal,setWithdrawal]=useState<{id:string;note:string}>();
  const [reload,setReload]=useState(0);
  const action=useRef(false);
  const pending=useRef<z.infer<typeof SolCanvasTaskRequest>|undefined>(undefined);
  const [linked,setLinked]=useState<Props["source"]>();
  const [follow,setFollow]=useState<string>();
  const [candidateId,setCandidateId]=useState<string>();
  const [requeryRevision,setRequeryRevision]=useState<number>();
  const pinned=useRef<string|undefined>(undefined);
  const parentTaskId=follow??linked?.briefId;
  const sourceBriefId=linked?.briefId??row?.sourceBriefId;
  const origin=useCanvasBrief(base,userId,activePanel?sourceBriefId:undefined,reload);
  const receipt=origin?.receipt;
  const sourceStale=!!(receipt?.withdrawnAt || receipt?.sessionStopped || receipt?.references?.stale || receipt?.memoryStale);
  // Compare native values once per saved revision. Only a matching single proof gets inline thumbnails.
  const proposal=activePanel && !sourceStale && !row?.execution && row?.revision===revision ? row?.preview : undefined;
  const comparison=useMemo(()=>{
    if(!savedDocument || !proposal)return;
    try{return compareSolProofs(savedDocument,proposal);}catch{return undefined;}
  },[savedDocument,proposal]);
  const mismatch=!!(proposal && savedDocument && !comparison);
  const cannotApprove=mismatch || savedDocument===null || sourceStale || !proposal ||
    !!(desk && (!savedDocument || (sourceBriefId && !receipt) || kept===proposal.previewId));
  const parentRevision=follow ? row?.execution?.revision??row?.revision : linked?.revision;
  const requery=requeryRevision!==undefined && requeryRevision===revision && !!parentTaskId;
  const prior=follow && row?.id===follow && !row.execution && (row.question || requery) ? row.editIntent : undefined;
  const edit=resolveCanvasEdit({message,selectedIds,candidateId,constraints},prior);
  const goals=edit?.goals;
  const outdated=!requery && !!parentTaskId && parentRevision!==undefined && revision!==parentRevision;
  const chooseText=useMemo(()=>!!(row && savedDocument && row.revision===revision && needsTextChoice(savedDocument,row)),
    [row,savedDocument,revision]);
  const waitingForChoice=chooseText && !candidateId && follow===row?.id && !requery;
  // A model can also ask a question without a mandatory choice. Show the same
  // selection feedback there, but do not require an answer by object ID.
  const offeringText=!!(desk && row?.question && row.revision===revision && row.candidates?.length &&
    row.candidates.every(item=>item.kind==="text") && !requery);
  const choiceIndex=candidateId ? (row?.candidates?.findIndex(item=>item.id===candidateId)??-1) : -1;
  const choice=row?.candidates?.[choiceIndex];
  // Reloading may clear the reference, or the designer may have selected a title
  // instead. Never silently replace a reference or widen the edit to that image.
  const deskItems=desk?.items;
  const originalProduct=useMemo(()=>{
    if(!deskItems || !offeringText || !choice || !row?.sourceBriefId || !receipt ||
      !row.selectedIds?.includes(receipt.target.shapeId))return;
    const original=deskItems.find(item=>item.id===receipt.target.shapeId && item.kind==="image" &&
      item.assetSha256===receipt.target.assetSha256);
    if(!original)return;
    const images=deskItems.filter(item=>item.kind==="image" && selectedIds.includes(item.id));
    if(images.length && images.every(item=>item.id===original.id || (!!original.assetId &&
      item.assetId===original.assetId && item.assetSha256===original.assetSha256)))return;
    return original;
  },[deskItems,offeringText,choice,row,receipt,selectedIds]);
  const consentKey=JSON.stringify([workspaceId,projectId,userId,readOnly,revision,selectedIds,frameId,activePanel,parentTaskId,candidateId,requery,desk?.reset]);
  const scopeVersion=useRef(0);
  const readGeneration=useRef(0);
  const [retryBlocked,setRetryBlocked]=useState(false);

  const isDesk=!!desk;
  useLayoutEffect(()=>{
    if(!isDesk)return;
    try{unresolved.current=journal().read();}
    catch{setError("浏览器无法核对提交编号。请允许会话存储后刷新。");}
  },[isDesk,journal]);

  useLayoutEffect(()=>{
    if(!source)return;
    if(action.current || pending.current || unresolved.current){
      setError("请先核对上次提交，再从原对话进入画布。");return;
    }
    setHistory([]);ownedTurn.current=undefined;dismissed.current=undefined;
    pinned.current=undefined;setRequeryRevision(undefined);
    setRow(null);setLoaded(false);setError("");setLinked(source);setFollow(undefined);setCandidateId(undefined);
  },[source]);

  useLayoutEffect(()=>{
    if(!desk || desk.reset===seenReset.current)return;
    seenReset.current=desk.reset;
    if(action.current || active(row) || pending.current || unresolved.current){
      setError("原任务仍在处理或等待核对，已保留当前对话。");return;
    }
    detach();setHistory([]);ownedTurn.current=undefined;
    if(row && !row.execution && (row.recoverablePreviewId || (row.preview && kept!==row.preview.previewId))){
      setError("上次预演尚未处理，已为你保留。");return;
    }
    dismissed.current=row?.id??dismissed.current;
    pinned.current=undefined;setRow(null);setLoaded(true);
  },[desk,kept,row]);

  useLayoutEffect(()=>{
    const el=thread.current;
    if(!el || !desk?.active || !atEnd.current)return;
    el.scrollTop=el.scrollHeight;
  },[desk?.active,row?.id,row?.status,row?.activity?.recent.length,row?.execution?.revision,row?.preview?.previewId,error,busy]);

  useEffect(()=>{
    setLoadingHistory(false);setHistoryError("");
    return ()=>query.current?.abort();
  },[row?.id,activePanel]);

  const earlier=previousTaskId(history[0]??row??undefined,[...history.map(turn=>turn.id),row?.id??""]);
  async function readEarlier(){
    if(!earlier || loadingHistory || !activePanel || history.length>=20)return;
    const controller=new AbortController();
    query.current=controller;
    setLoadingHistory(true);setHistoryError("");
    try{
      const result=await canvasRequest(base+"?canvasTask="+encodeURIComponent(earlier),userId,undefined,controller.signal);
      if(controller.signal.aborted)return;
      if(!result || result.id!==earlier || active(result))throw new Error();
      atEnd.current=false;
      setHistory(turns=>[canvasTranscript(result),...turns]);
    }catch{
      if(!controller.signal.aborted)setHistoryError("暂时无法读取上一轮，可稍后再试。");
    }finally{if(!controller.signal.aborted)setLoadingHistory(false);}
  }

  const acceptTurn=useCallback((result:SolCanvasTaskView)=>{
    const requestId=unresolved.current;
    if(requestId){
      if(result.mutationId!==requestId)throw new Error("回执和提交编号不匹配，请核对原任务。");
      journal().confirm(requestId);
      unresolved.current=undefined;
    }
    if(isDesk && currentRow.current && currentRow.current.id!==result.id){
      const turn=canvasTranscript(currentRow.current);
      setHistory(turns=>[...turns,turn].slice(-20));
    }
    if(isDesk && active(result))ownedTurn.current=result.id;
    setFollow(isDesk && resumable(result)?result.id:undefined);
    setLinked(undefined);setRequeryRevision(undefined);setCandidateId(undefined);
    const draft=latestDraft.current;
    if(!isDesk || draft.value.trim()===(pending.current?.message??result.message))draft.set("");
    pending.current=undefined;setRetryBlocked(false);setConstraints(undefined);setVisual(false);
    pinned.current=result.id;setRow(result);
  },[journal,isDesk]);

  useLayoutEffect(()=>{
    const version=scopeVersion.current;
    setConstraints(undefined);setVisual(false);
    if(pending.current)setRetryBlocked(true);
    return ()=>{scopeVersion.current=version+1;};
  },[consentKey]);

  useEffect(()=>{
    if(!activePanel)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const poll=async(id?:string)=>{
      const generation=readGeneration.current;
      try{
        const params=new URLSearchParams({canvasTask:id??""});
        if(linked)params.set("canvasBrief",linked.briefId);
        const mutationId=unresolved.current??pending.current?.mutationId;
        if(mutationId && !id)params.set("canvasMutation",mutationId);
        let photoRevision:number|undefined;
        const result=await canvasRequest(base+"?"+params,userId,undefined,controller.signal,(paused,photo)=>{
          setSubmissionPaused(paused);photoRevision=photo;
        });
        if(controller.signal.aborted || generation!==readGeneration.current)return;
        if(!action.current){
          if(mutationId!==(unresolved.current??pending.current?.mutationId))return;
          setLoaded(true);
          if (!id && !linked) {
            setLatestPhoto(!result && !mutationId ? photoRevision : undefined);
            onCanvasEmpty?.(!result && !mutationId);
          }
          if(!result && mutationId){setError("尚未找到这次提交，请保留原编号核对。");return;}
          if(result && linked && result.sourceBriefId!==linked.briefId)throw new Error("任务归属已变化，请刷新。");
          if(id && result?.id!==id)throw new Error("这项任务已不可用，请刷新。");
          if(mutationId && result){
            if(result.mutationId!==mutationId)throw new Error("回执和提交编号不一致，请核对原任务。");
            acceptTurn(result);
          }else if(result?.id!==dismissed.current || !result){
            setRow(result);
            if(result)pinned.current=result.id;
            if(result && (linked || ownedTurn.current===result.id) && resumable(result))setFollow(result.id);
            if(!active(result))ownedTurn.current=undefined;
          }
        }
        if(active(result))timer=setTimeout(()=>void poll(result!.id),1500);
      }catch(cause){
        if(!controller.signal.aborted && generation===readGeneration.current){setError(messageOf(cause));setLoaded(true);}
      }
    };
    void poll(pending.current || unresolved.current?undefined:pinned.current);
    return ()=>{controller.abort();clearTimeout(timer);};
  },[base,userId,reload,linked,activePanel,desk?.reset,acceptTurn,onCanvasEmpty]);

  const blocked=submissionPaused || !!desk?.stale || !edit || !loaded || !activePanel || outdated || (!!parentTaskId && sourceStale) ||
    waitingForChoice || !!originalProduct || !!(desk && candidateId && row?.sourceBriefId && !receipt) ||
    readOnly || busy || retryBlocked || !!unresolved.current || active(row) || (!pending.current && !message.trim());
  const canCritique=!!reviewEntry && !!desk && activePanel && !readOnly && !busy && !retryBlocked &&
    !submissionPaused && loaded && !active(row) && !pending.current && !unresolved.current && !desk.stale &&
    !!savedDocument && revision===reviewEntry.revision && frameId===reviewEntry.id &&
    desk.selected?.length===1 && desk.selected[0]===frameId && selectedIds.length===1 && selectedIds[0]===frameId &&
    !parentTaskId && !message.trim() && !constraints && !visual &&
    !(row && !row.execution && (row.recoverablePreviewId || (row.preview && kept!==row.preview.previewId)));
  const photoQuestion=onPhotoQuestion && !blocked && !sourceStale && !visual && !constraints && !frameId && !goals &&
    !reviewEntry && !parentTaskId && !candidateId && !pending.current &&
    (!row || row.status==="FAILED" && !row.preview && !row.recoverablePreviewId && !row.parentTaskId && !row.visualReceipt && !row.execution) &&
    selectedIds.length===1 && desk?.selected?.length===1 && desk.selected[0]===selectedIds[0] &&
    asksForPhotoFeedback(message);
  async function submit(critique=false,layoutOnly=false){
    if((critique ? !canCritique : blocked) || action.current || unresolved.current)return;
    if(!critique && !layoutOnly && photoQuestion){
      onPhotoQuestion?.(selectedIds[0]!,message);
      return;
    }
    dismissReview?.();
    atEnd.current=true;
    action.current=true;setBusy(true);setError("");
    try{
      if(!pending.current){
        const before=scopeVersion.current;
        setVisual(false);
        const scope=await prepare();
        if(before!==scopeVersion.current || ((desk || visual || goals || critique) && (revision!==scope.revision || frameId!==scope.frameId ||
          JSON.stringify(selectedIds)!==JSON.stringify(scope.selectedIds))))
          throw new Error(visual || critique?"画布版本或选区已变化，请重新确认审稿范围。":"画布版本或选区已变化，请重新提交。");
        if(parentTaskId && (requery ? requeryRevision!==scope.revision : parentRevision!==undefined && parentRevision!==scope.revision))
          throw new Error("原任务版本已变化，请从当前画布重新查找对象。");
        const inspect=frameId ? {scope:"rendered_frame",frameId} : {scope:"rendered_canvas"};
        // A proof action is always one fresh request for precisely one saved frame.
        // Never promote a stale frame to whole-canvas inspection or inherit an edit.
        if(critique && (!reviewEntry || scope.frameId!==reviewEntry.id || scope.revision!==reviewEntry.revision))
          throw new Error("画框或版本已变化，请重新选择作品。");
        const next=SolCanvasTaskRequest.parse(critique ? {
          action:"plan-objects",mutationId:crypto.randomUUID(),revision:scope.revision,selectedIds:scope.selectedIds,
          message:"请只审阅所选画框的实际成图，不改画布，不重新生图。核对主标题原文、商品完整性、文案与留白。结合画框内的实际位置，指出最影响交付的一处问题和具体修改建议。若没有明显问题请直说，看不清的内容请注明。",
          reviewOnly:true,inspect:{scope:"rendered_frame",frameId:scope.frameId},
        } : {action:"plan-objects",mutationId:crypto.randomUUID(),
          revision:scope.revision,selectedIds:scope.selectedIds,message,parentTaskId,candidateId,constraints,...(requery && {requery:true}),...(visual && {inspect})});
        if(desk){
          try{journal().remember(next.mutationId);}
          catch{throw new Error("无法保存本次提交编号，尚未发送。请先核对原任务或检查会话存储。");}
          unresolved.current=next.mutationId;
        }
        pending.current=next;
      }
      const result=await canvasRequest(base,userId,pending.current);
      if(!result)throw new Error("还没有收到提交回执。");
      acceptTurn(result);setReload(n=>n+1);
    }catch(cause){
      if(desk && cause instanceof CanvasRejection && unresolved.current){
        try{
          journal().confirm(unresolved.current);
          unresolved.current=undefined;pending.current=undefined;setRetryBlocked(false);
        }catch{ /* No new dispatch while the previous number is unresolved. */ }
      }
      setError(messageOf(cause));
    }finally{action.current=false;setBusy(false);}
  }
  async function cancelQueued(){
    if(!row?.mutationId || row.status!=="PENDING" || !activePanel || readOnly ||
      action.current || pending.current || unresolved.current)return;
    action.current=true;setBusy(true);setError("");
    setWithdrawal(undefined);readGeneration.current++;
    try{
      const result=await canvasRequest(base,userId,{action:"cancel-queued-objects",id:row.id,mutationId:row.mutationId});
      if(!result?.cancelledBeforeStart || result.status!=="FAILED" || result.id!==row.id || result.mutationId!==row.mutationId)
        throw new Error("撤回结果尚未确认，请读取原任务。");
      if(currentRow.current?.id!==row.id)return;
      ownedTurn.current=undefined;
      pinned.current=row.id;
      setRow(result);setFollow(undefined);setCandidateId(undefined);setVisual(false);setConstraints(undefined);
    }catch(cause){
      if(currentRow.current?.id===row.id)setWithdrawal({id:row.id,note:cause instanceof CanvasRejection
        ? cause.message : "撤回请求的结果未确认，以下以原任务进度为准。"});
    }finally{
      // Ignore any pending GET from before the atomic worker claim / cancellation.
      readGeneration.current++;action.current=false;setBusy(false);setReload(n=>n+1);
    }
  }
  async function reviewPreview(actionName:"approve-objects"|"recover-objects"){
    const previewId=actionName==="recover-objects"?row?.recoverablePreviewId:row?.preview?.previewId;
    if(!row || !previewId || action.current || !activePanel || pending.current || unresolved.current || readOnly)return;
    if(actionName==="approve-objects" && cannotApprove)return;
    action.current=true;setBusy(true);setError("");
    try{
      const before=scopeVersion.current;
      const scope=await prepare();
      if(before!==scopeVersion.current || scope.revision!==row.revision)
        throw new Error("画布版本或选区已变化，请重新预演。");
      const result=await canvasRequest(base,userId,{action:actionName,id:row.id,previewId});
      if(!result || result.id!==row.id)throw new Error("暂时无法确认保存结果，请读取原任务。");
      setRow(result);
      if(desk && result.execution)setFollow(result.id);
      if(result?.execution && result.execution.revision!==scope.revision)await refresh(result.execution.revision);
    }catch(cause){setError(messageOf(cause));}
    finally{action.current=false;setBusy(false);}
  }

  function continueFrom(task:SolCanvasTaskView,id?:string){
    setFollow(task.id);setCandidateId(id);setError("");
    if(id && !message.trim())setMessage("按原要求修改我指定的对象。");
  }
  function requeryObjects(){
    if(row && canContinue)setFollow(row.id);
    setRequeryRevision(revision);setCandidateId(undefined);setError("");setVisual(false);
    if(!message.trim() || message==="按原要求修改我指定的对象。")setMessage("按原目标在当前版本重新查找对象，遇到同名对象先让我选择。");
  }
  function detach(){
    setRequeryRevision(undefined);
    setFollow(undefined);setCandidateId(undefined);setLinked(undefined);setError("");setVisual(false);
  }
  const inferred=resolveCanvasEdit({message,selectedIds,candidateId},prior)?.goals;
  const limits=[["degrees","角度归零"],["keepSize","保持尺寸"],["keepCenter","保持中心"],["onlyTargets","只改指定对象"]] as const;
  const frozen=busy || readOnly || !!pending.current || !!unresolved.current;
  const currentRevision=row?.execution?.revision??row?.revision;
  const canContinue=resumable(row);
  const priorRevision=parentTaskId ? parentRevision : canContinue?currentRevision:undefined;

  const working=active(row) || busy;
  const empty=loaded && !row && !sourceBriefId && !pending.current && !unresolved.current && !error;
  const refreshButton=<button className="inline-flex min-h-9 items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
        type="button" disabled={busy} onClick={()=>{setError("");setReload(n=>n+1);}}>
        <RefreshCw size={13} aria-hidden/>读取任务
      </button>;
  const settings=<>
      {(candidateId || !!selectedIds.length) && <fieldset className="space-y-2 text-xs leading-5" disabled={frozen}>
        <legend className="font-medium">保存时核对{candidateId?"指定对象":"选中对象"}</legend>
        <div className="flex flex-wrap gap-1">{limits.map(([key,label])=>{
          const active=goals?.[key]!==undefined;
          const required=inferred?.[key]!==undefined;
          return <button key={key} type="button" aria-pressed={active} disabled={required}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 hover:bg-muted aria-pressed:border-primary/40 aria-pressed:bg-accent-soft aria-pressed:text-accent-deep disabled:cursor-not-allowed"
            onClick={()=>{
              const next={...constraints};
              if(active)delete next[key];
              else if(key==="degrees")next.degrees=0;
              else next[key]=true;
              setConstraints(Object.keys(next).length?next:undefined);
            }}>{active && <Check aria-hidden size={12}/>}{key==="degrees" && goals?.degrees ? "最终角度 "+goals.degrees+"°" : label}</button>;
        })}</div>
        {goals && <p className="text-muted-foreground">要求中已明确的限制会自动勾选。无法满足时不会生成可保存的预演。</p>}
      </fieldset>}
      {!!selectedIds.length && <p className="text-xs leading-5 text-muted-foreground">选中同一商品图和文字可沿用该商品的设计经验。多个商品请分开选。</p>}
      <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-xl bg-background px-2.5 py-2 text-xs">
        <input className="accent-primary" type="checkbox" checked={visual}
          disabled={submissionPaused || frozen || revision===undefined || !!desk && active(row)} onChange={event=>setVisual(event.currentTarget.checked)}/>
        允许一次{frameId?"所选画框":"整张画布"}视觉审稿
        <Eye aria-hidden size={15} className="ml-auto shrink-0 text-muted-foreground"/>
      </label>
  </>;
  const frameReview=useMemo(()=>sourceStale && row?.visual?.scope==="rendered_frame" ? {state:"unverified" as const}
    :frameReviewForDisplay(row,desk?.stale || error ? null : savedDocument,revision),
    [row,sourceStale,desk?.stale,error,savedDocument,revision]);
  const invalidReview=frameReview?.state==="unverified" || (row?.visual?.scope==="rendered_canvas" && !verifiedCanvasReview(row));
  const recommendation=invalidReview && !row?.preview && row?.visualReceipt?.state==="valid"
    ? undefined : row?.recommendation;
  const turnText=desk && (recommendation || row?.question);
  const failure=row && canvasFailure(row);
  const restoreText=row?.status==="FAILED" && !readOnly && activePanel && !row.recoverablePreviewId && !row.preview &&
    !row.visualReceipt && !row.parentTaskId && !parentTaskId && !message && !sourceStale && !row.execution
    ? row.message : undefined;
  // Resolve the previous turn first. A later selection can veto this match,
  // but must never disambiguate an old request or supply a missing selection.
  const imageItems=failure?.imageEdit && restoreText && desk?.stageImageEdit && !desk.stale && !reviewEntry &&
    !sourceBriefId && !frameId && !constraints && !visual && !error && revision!==undefined ? savedDocument?.items : undefined;
  const originalImage=imageItems && row?.revision===revision && row?.selectedIds
    ? imageEditTarget(imageItems,row.selectedIds) : undefined;
  // If the original is unknown (including a newer canvas), only a distinct,
  // explicit choice of the current selection can start a new edit draft.
  const currentImage=imageItems && (originalImage || desk?.selected?.length===1)
    ? imageEditTarget(imageItems,selectedIds,desk?.selected) : undefined;
  const recoverImage=originalImage && currentImage?.id!==originalImage.id ? undefined : currentImage;
  const withheld=!!row?.preview && kept===row.preview.previewId;
  const continueSummary=<>
    <p className="break-words">{row?.goal??linked?.goal??row?.message}</p>
    {prior && prior.message!==row?.goal && <p className="break-words">改稿要求 · {prior.message}</p>}
    {onDelivery && selectedIds.length>0 && <p>要用选中的图片做多尺寸排版，请开始新任务，一起写明标题和所需尺寸。</p>}
    <button type="button" className="underline" disabled={frozen} onClick={detach}>解除关联，开始新任务</button>
  </>;
  const originLabel=(id:string)=>{
    const item=savedDocument?.items.find(item=>item.id===id);
    const label=item?.text?.slice(0,32);
    if(item?.kind!=="frame")return label || id;
    return (label || (item.w===item.h?"方形":item.w>item.h?"横向":"竖向"))+" · "+position(item.w)+" × "+position(item.h);
  };
  function nextChoiceStep(){
    if(originalProduct)return selectedIds.length ? "引用原商品会替换当前引用，只改这处文字。" : "请引用原商品，只改这处文字。";
    if(row?.sourceBriefId && !receipt)return origin?.error ? "请重新读取原对话。" : "正在核对原商品…";
    return blocked ? "" : "发送后先看预演，确认再保存。";
  }
  const choiceNotice=desk && offeringText && !sourceStale && !desk.stale && !outdated && !frozen && !working && (
    choice ? <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span role="status" className="min-w-0 text-pretty">
        已选第 {choiceIndex+1} 处{choice.frameId && " · "+originLabel(choice.frameId)}
        。{nextChoiceStep()}
      </span>
      {originalProduct && <button type="button" className={button} disabled={!savedDocument}
        onClick={()=>desk.bind([originalProduct.id])}>引用原商品 · {objectName(originalProduct)}</button>}
    </div> : waitingForChoice ? <span role="status">有多处同名文字，先选要改的那一处。可点定位图标在画布上查看。</span> : null
  );
  const locate=(id:string,label:string)=>desk && currentRevision===revision &&
    <button type="button" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
      aria-label={"在画布中定位"+label} onClick={()=>desk.locate(id)}><LocateFixed size={15}/></button>;
  return <section aria-label="Sol 画布设计" data-sol-object-panel="" className={desk?"sol-channel":"min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-contain pb-3 text-sm leading-relaxed [overflow-wrap:anywhere] [&_summary]:cursor-pointer"}>
    <div className={desk?"sol-thread":"contents"} ref={thread}
      onScroll={event=>{
        const el=event.currentTarget;
        atEnd.current=el.scrollHeight-el.clientHeight-el.scrollTop<36;
      }}>
    {desk ? <>
      {earlier && history.length<20 && <button type="button" className="block w-full text-center text-xs text-muted-foreground hover:text-foreground"
        disabled={loadingHistory} onClick={()=>void readEarlier()}>{loadingHistory?"正在读取…":"查看上一轮对话"}</button>}
      {historyError && <p role="status" className="text-xs text-muted-foreground">{historyError}</p>}
      {history.map(turn=><Fragment key={turn.id}>
        {turn.message && <div className="sol-user">{turn.message}</div>}
        {turn.reply && <div className="sol-answer"><SolMark prefs={desk.prefs} size={18}/><div>{turn.reply}</div></div>}
      </Fragment>)}
      {row?.message && <div className="sol-user">{row.message}</div>}
      {turnText && <div className="sol-answer"><SolMark prefs={desk.prefs} size={18}/><div>{turnText}</div></div>}
      {!loaded && !error && <p className="text-xs text-muted-foreground" role="status">正在读取画布任务…</p>}
      {readOnly && <p className="text-xs text-muted-foreground">当前账号可查看画布记录。</p>}
    </> :
    <div className="flex items-center gap-2.5">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-deep">
        {working ? <LoaderCircle aria-hidden size={18} className="motion-safe:animate-spin"/> : <Sparkles aria-hidden size={18}/>}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="font-semibold text-foreground">Sol 画布助手</h3>
        <p className="text-xs text-muted-foreground">{readOnly ? "仅查看" : revision===undefined ? "等待读取画布" : "画布版本 "+revision}</p>
      </div>
      {refreshButton}
    </div>}
    {error && <p role="alert" className="rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">{error}</p>}
    {desk && (error || unresolved.current && !busy) && refreshButton}
    {withdrawal && withdrawal.id===row?.id && active(row) && !error && <p role="status" className="text-xs text-muted-foreground">{withdrawal.note}</p>}
    {desk && row?.activity && !sourceStale && !error
      ? <SolWorkProgress key={"progress-"+row.id} activity={row.activity} running={active(row)} expanded={desk.prefs.expanded} reduce={desk.prefs.reduce}/>
      : active(row) && !error && <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
      <LoaderCircle aria-hidden size={14} className={desk?.prefs.reduce?"":"motion-safe:animate-spin"}/>
      {row?.status==="PENDING"?"画布任务已提交，正在排队…":(desk?.prefs.name??"Sol")+" 正在检查画布…"}
    </p>}
    {desk && activePanel && !readOnly && row?.status==="PENDING" && row.mutationId && !error &&
      <button type="button" className="sd-link min-h-8 text-xs" disabled={frozen} onClick={()=>void cancelQueued()}>撤回排队任务</button>}
    {row?.cancelledBeforeStart ? <div className="text-xs leading-5 text-muted-foreground">
      <p role="status">已撤回排队任务，尚未开始执行。</p>
      {!readOnly && row.message && !message.trim() && <button className="sd-link min-h-8" type="button" disabled={frozen}
        onClick={()=>{setMessage(row.message!);setVisual(false);setConstraints(undefined);}}>重新编辑原要求</button>}
    </div> : row && failure && <div className={failure.imageEdit ? "space-y-1.5 rounded-xl border border-border bg-card p-3 text-sm leading-6" : "space-y-1 text-xs leading-5"}>
      <p role="alert" className={failure.imageEdit ? undefined : "rounded-xl bg-destructive/10 p-3 text-destructive"}>
        {row.recoveredFrom?"原会话中断 · ":""}{failure.message}</p>
      {restoreText && (recoverImage ? <>
        <p className="text-xs leading-5 text-muted-foreground">
          {!originalImage ? "无法确认原图。可以改用当前选中的" : row.selectedIds?.length ? "将带入原图" : "画布上只有一张可编辑的图片，将带入"}「{objectName(recoverImage)}」和原要求。请核对后再发送，改图可能消耗额度。
        </p>
        <button type="button" className={button} disabled={frozen}
          onClick={()=>desk?.stageImageEdit?.(restoreText,recoverImage.id)}>{originalImage?"带到对话改图":"用当前选图继续"}</button>
      </> : <>
        {failure.imageEdit && <p className="text-xs text-muted-foreground">{row.revision!==revision && "画布已更新，"}无法确认原图。请先在画布上选择要修改的图片。</p>}
        <button type="button" className="sd-link min-h-8" disabled={frozen}
          onClick={()=>{
            if (imageItems && desk?.switchWithDraft) return desk.switchWithDraft("image",restoreText,[]);
            setVisual(false);setConstraints(undefined);setMessage(restoreText);composer.current?.focus();
          }}>{imageItems && desk?.switchWithDraft ? "只带文字到对话改图" : "重新编辑原要求"}</button>
      </>)}
    </div>}
    {desk && empty && latestPhoto!==undefined && revision===latestPhoto && savedDocument && !reviewEntry &&
      <button type="button" className="sd-link text-left text-xs" disabled={busy}
        onClick={()=>desk.switchMode("discuss")}>查看上次原图审阅 · 版本 {latestPhoto}</button>}
    {!desk && empty && !readOnly && <div className="space-y-1 pt-3">
      <p className="text-base font-semibold">想先调整哪里？</p>
      <p className="text-xs leading-5 text-muted-foreground">直接描述目标，或在画布上选中对象。Sol 会先展示改动，等你确认后再保存。</p>
    </div>}
      {parentTaskId && <div className={desk?"space-y-1.5 text-xs leading-5 text-muted-foreground":"space-y-1.5 rounded-xl border border-border bg-background p-3 text-xs leading-5"} aria-label="本次续作">
        {desk?<details className="space-y-1.5"><summary>沿用{follow?"画布任务":"原对话"}{parentRevision!==undefined && " · 版本 "+parentRevision}</summary>{continueSummary}</details>
          :<><p className="font-medium">继续{follow?"画布任务":"原对话"} · 版本 {parentRevision}</p>{continueSummary}</>}
        {!edit && <p role="alert">选区或角度与原要求冲突。请核对选择，或解除关联后重新提交。</p>}
        {candidateId && !offeringText && <p>已指定 {choice?.label} · {candidateId}</p>}
        {requery && <p role="status">沿用原目标，在版本 {revision} 重新查找。旧候选和审批已失效。</p>}
        {outdated && <p role="status">画布已更新，旧候选和审批已失效。</p>}
      </div>}
      {!requery && revision!==undefined && priorRevision!==undefined && revision>priorRevision &&
        <button type="button" className={button} disabled={frozen} onClick={requeryObjects}>沿用目标，在新版本重新查找</button>}
      {sourceBriefId && onOpenBrief && <button type="button" className="text-xs underline" disabled={busy}
        onClick={()=>onOpenBrief(sourceBriefId)}>查看原对话</button>}
      {origin?.error && <p className="text-xs" role="status">{origin.error}</p>}
      {sourceStale && <p className="text-xs" role="status">原对话已结束或依据已失效。请开始新任务。</p>}
      {receipt && generations && onOpenTask && <SolCanvasDeliveries brief={receipt} generations={generations} onOpenTask={onOpenTask} compact={offeringText}/>}
      {row && canContinue && (!desk || !follow || row.question) && !pending.current && !sourceStale && <div className="space-y-2 text-xs">
        {!desk && row.question && <p className="font-semibold text-accent-deep">Sol 待确认 · {row.question}</p>}
        {currentRevision===revision ? <>
          {row.question && !!row.candidates?.length && <ol className="space-y-1" aria-label="上次查找的对象">
            {row.candidates.map((item,i)=><li key={item.id} className="flex items-center gap-1"
              onPointerEnter={()=>desk?.highlight(item.id)} onPointerLeave={()=>desk?.highlight()}
              onFocus={()=>desk?.highlight(item.id)} onBlur={()=>desk?.highlight()}>
              <button type="button" title={"对象编号 "+item.id} className="min-w-0 flex-1 break-words rounded-xl border border-border bg-card p-3 text-left leading-5 hover:bg-muted aria-pressed:border-primary aria-pressed:bg-accent-soft"
                disabled={frozen} aria-pressed={candidateId===item.id} onClick={()=>continueFrom(row,item.id)}>
                {desk && candidateId===item.id && <Check aria-hidden className="float-right text-accent-deep" size={16}/>}
                {i+1}. {item.label}{!desk && " · "+item.id}
                {item.x!==undefined && item.y!==undefined && <span className="block text-muted-foreground">
                  {item.frameId?"画框 "+originLabel(item.frameId):"父级 "+originLabel(item.parentId)} · 位置 ({position(item.x)}, {position(item.y)})
                </span>}
              </button>
              {locate(item.id,item.label+" · 第 "+(i+1)+" 处")}
            </li>)}
          </ol>}
          {!follow && !chooseText && <button type="button" className={button} disabled={frozen} onClick={()=>continueFrom(row)}>
            {row.question?"回答上次问题":"继续这项画布任务"}</button>}
        </> : row.question && <p>画布已更新，旧候选已失效。请按当前版本重新查找。</p>}
      </div>}
    {row?.recoverablePreviewId && <section className="space-y-2 rounded-xl border border-primary/20 bg-accent-soft p-3 text-xs leading-5" aria-label="找回预演">
      <p>已保留上次有效的画布操作。重新核对不会调用模型或修改画布。</p>
      {revision!==row.revision ? <p>画布版本已变化，请重新预演。</p> :
        <button type="button" className={button} disabled={frozen || sourceStale || !activePanel}
          onClick={()=>void reviewPreview("recover-objects")}>重新核对并找回预演</button>}
    </section>}
    {row?.recoveredFrom && !row.execution && <p role="status">已重新核对工具预演。请检查下面的实际改动，确认后才会保存。</p>}
    {!desk && row?.message && !parentTaskId && <p className="break-words text-xs text-muted-foreground">上次需求 · {row.message}</p>}
    {!desk && recommendation && <p className="whitespace-pre-wrap text-[13px] leading-6">{recommendation}</p>}
    {row?.status==="SUCCEEDED" && row.delivery && onDelivery && <section aria-label="多尺寸排版建议"
      className="space-y-2.5 rounded-2xl border border-border bg-card p-3 text-xs leading-5">
      <h3 className="break-words text-sm font-semibold">{row.delivery.title}</h3>
      <div className="flex flex-wrap gap-1.5">{row.delivery.sizes.map(key=>
        <span className="rounded-lg bg-muted px-2 py-1" key={key}>
          {variantSizes[key].label} {variantSizes[key].w} × {variantSizes[key].h}
        </span>)}</div>
      {revision!==row.revision ? <p>画布已更新，旧建议无法重复创建。已保存的画框可从「导出 → 多尺寸」打包。</p> :
        <button type="button" className={primary+" w-full"} disabled={frozen || !activePanel || !savedDocument || !!desk?.stale}
          onClick={()=>onDelivery(row.delivery!,row.revision,async()=>{
            const latest=await canvasRequest(base+"?canvasTask=",userId);
            if(!latest || latest.id!==row.id || latest.status!=="SUCCEEDED" || latest.revision!==row.revision ||
              JSON.stringify(latest.delivery)!==JSON.stringify(row.delivery))
              throw new Error("当前任务、画布或资料已变化，请关闭后重新准备。");
          })}>预览排版并校对文案</button>}
    </section>}
    {row?.preview && !row.execution && withheld && <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>已保留原稿，画布未修改。</span>
      <button type="button" className={button} disabled={frozen} onClick={()=>setKept(undefined)}>重新查看预演</button>
    </div>}
    {row?.preview && !row.execution && !withheld && <section className="space-y-3 rounded-2xl border border-border bg-card p-3" aria-label="预演影响对象">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">预演 · {row.preview.changes.length} 个对象</p>
        <span className="rounded-md bg-accent-soft px-2 py-1 text-xs text-accent-deep">尚未保存</span>
      </div>
      {row.preview.changes.map(({before,after})=><div key={after.id} className="space-y-1.5 break-words border-b border-border pb-3 text-xs leading-5">
        <div className="flex items-center justify-between gap-2"
          onPointerEnter={()=>currentRevision===revision && desk?.highlight(before.id)} onPointerLeave={()=>desk?.highlight()}>
          <p className="font-medium">{before.label} · {before.id}</p>{locate(before.id,before.label)}
        </div>
        <ul className="space-y-1 tabular-nums">{changes(before,after).map(field=><li key={field.field}>
          <span className="text-muted-foreground">{field.label}　{field.from}</span> → <strong className="font-medium text-accent-deep">{field.to}</strong>
        </li>)}</ul>
        {row.preview!.operations.filter(op=>op.id===after.id && op.action==="text").at(-1) &&
          <details><summary>查看完整拟写文字</summary>
            <p className="whitespace-pre-wrap">{row.preview!.operations.filter(op=>op.action==="text").filter(op=>op.id===after.id).at(-1)?.value}</p>
          </details>}
      </div>)}
      {activePanel && !sourceStale && savedDocument && revision===row.revision &&
        <SolCompareButton inline={!!desk && !!activePanel} key={row.preview.previewId} doc={savedDocument} comparison={comparison}/>}
      {mismatch && <p className="text-xs" role="status">画布与预演记录不一致，已暂停确认。请重新预演。</p>}
      {revision!==undefined && revision!==row.revision && <p className="text-xs">画布版本已更新，请重新预演。</p>}
      <div className="flex items-center gap-2">
        {desk && <button className={button+" shrink-0"} type="button" disabled={frozen} onClick={()=>setKept(row.preview!.previewId)}>保留原稿</button>}
        <button className={primary+" flex-1"} type="button" disabled={frozen || cannotApprove} onClick={()=>void reviewPreview("approve-objects")}>
          确认并保存 {row.preview.changes.length} 个对象</button>
      </div>
    </section>}
    {row?.execution && <section aria-label="已保存对象" className="space-y-2 rounded-xl border border-success/25 bg-success/5 p-3 text-xs leading-5">
      <p role="status" className="flex items-center gap-1.5 font-semibold"><CircleCheck aria-hidden className="shrink-0 text-success" size={15}/>已回读版本 {row.execution.revision} · {row.execution.objects.length} 个对象</p>
      <ul>{row.execution.objects.map(item=><li key={item.id} className="flex items-center justify-between gap-2">
        <span>{item.label} · {item.id}</span>{locate(item.id,item.label)}
      </li>)}</ul>
      {revision!==undefined && revision<row.execution.revision && <button className={button} disabled={busy}
        onClick={()=>void refresh(row.execution!.revision).catch(cause=>setError(messageOf(cause)))}>同步画布</button>}
    </section>}
    {row?.trace && <details key={row.id} open={desk?.prefs.expanded} className="space-y-1 text-xs leading-5 text-muted-foreground"><summary>本轮依据与工具记录</summary>
      <p>已加载技能 · {row.trace.skills.join("、")}</p>
      <p>工具记录 · {row.trace.toolReads.join("、") || "无"}</p>
      <p>已检索到的确认经验 · {row.memoryCount??0} 条</p>
      <p className="text-muted-foreground">技能库版本 {row.trace.libraryRevision.slice(0,12)} · 是否采用以实际保存结果为准</p>
    </details>}
    {row?.visual && !invalidReview && row.visualReceipt?.state==="valid" && row.status==="FAILED" &&
      <p className="text-xs leading-5">视觉审稿已完成，后续答复未完成。下方保留了原审稿结果，无需重复看图。</p>}
    {row?.status==="FAILED" && row.visualReceipt?.state==="result_unqualified" && failure ? null :
      frameReview ? <SolFrameReview review={frameReview} expanded={row?.status==="FAILED" || !!desk?.prefs.expanded}
      onOpen={desk && row?.status==="SUCCEEDED" ? onReviewFrame : undefined}/> :
      row?.visual && <CanvasFindings row={row} revision={revision} expanded={!!desk?.prefs.expanded}/>}
    {row && !invalidReview && !sourceStale && !error && !desk?.stale && onRepair && savedDocument &&
      revision!==undefined && activePanel && !readOnly && <SolReviewRepair
        repairs={reviewRepairs(row,savedDocument,revision)} disabled={frozen || submissionPaused}
        reason={repairUnavailable} tasks={generations} onOpen={onRepair} onHighlight={desk?.highlight} onTask={onOpenTask}/>}
    {row?.visualReceipt && <SolVisualReceiptDetails receipt={row.visualReceipt}/>}
    </div>
    {desk?<SolComposer desk={desk} value={message} onChange={setMessage} maxLength={SOL_REQUEST_MAX_LENGTH}
      canStageImage={!sourceStale && !visual && !constraints && !frameId && !goals && !reviewEntry &&
        !parentTaskId && !candidateId && !pending.current && !unresolved.current && !photoQuestion}
      label="画布设计要求" placeholder={working?"先写下一条，完成后再发送":row || parentTaskId?"继续说说你的想法…":onDelivery && selectedIds.length?"试试「标题用春日，做一套主图、竖版海报和横幅」":"描述想调整的画面或文字…"}
      onSend={()=>void submit()} disabled={blocked} locked={readOnly} action={photoQuestion?"选择照片审阅范围":"准备画布操作"} busy={working}
      settings={<div className="space-y-3">
        {settings}
        {!error && !unresolved.current && <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">{revision===undefined?"等待读取画布":"画布版本 "+revision}</span>{refreshButton}
        </div>}
      </div>}
      notice={unresolved.current && !busy ? <span>提交结果待核对。请读取原任务，暂不重复发送。</span>
        :submissionPaused?<span>暂未开放画布任务。草稿会保留。{hasImageHistory && desk
          ? <button type="button" className="sd-link underline" onClick={()=>desk.switchMode("image")}>查看原图对话</button>
          : "可在本轮设置中重新读取。"}</span>
        :reviewEntry?<div className="grid gap-2" data-testid="sol-frame-consent">
          <span>{canCritique ? reviewEntry.label+" · 版本 "+reviewEntry.revision+"。仅发送这一幅的渲染图与框内排版测量，核对商品、文字和构图。会使用视觉与文字模型，不改画布。"
            : !loaded || working ? "正在核对画框与任务状态…" : "请核对当前选区、保存状态和待处理的任务，或返回审稿重新选取画框。"}</span>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={!canCritique} onClick={()=>void submit(true)}>确认审稿一次</button>
            <button type="button" className={button} disabled={busy} onClick={dismissReview}>取消</button>
          </div>
        </div>
        :photoQuestion?<span>发送后先确认是否看这张照片。<button type="button" className="sd-link underline"
          onClick={()=>void submit(false,true)}>仅问布局（只用文字模型）</button></span>
        :visual || choiceNotice ? <>{visual && <span>已允许一次{frameId?"所选画框":"整张画布"}视觉审稿</span>}{choiceNotice}</>
        :working && message.trim()?<span>保留补充内容，完成后由你发送。</span>:undefined}
      empty={empty && !readOnly}/> :
    <form className="space-y-3" onSubmit={event=>{event.preventDefault();void submit();}}>
      <div className="rounded-2xl border border-border bg-card p-3 transition-colors focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/10">
        <div className="mb-2 flex items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-1.5 font-medium text-accent-deep">
            {selectedIds.length ? <Focus aria-hidden size={14}/> : <Scan aria-hidden size={14}/>}
            {selectedIds.length ? "已选 "+selectedIds.length+" 个对象" : "从当前画布中查找对象"}
          </span>
          <span aria-hidden className="tabular-nums text-muted-foreground">{message.length}/{SOL_REQUEST_MAX_LENGTH}</span>
        </div>
        <label className="block">
          <span className="sr-only">画布设计要求</span>
          <textarea ref={composer} className="block min-h-20 w-full resize-y bg-transparent text-[13px] leading-6 outline-none placeholder:text-muted-foreground" rows={3} maxLength={SOL_REQUEST_MAX_LENGTH}
            placeholder="例如，把标题加粗，并把两张商品图移到同一水平线"
            disabled={busy || readOnly || !!pending.current} value={message} onChange={event=>setMessage(event.target.value)}/>
        </label>
        {empty && !frozen && !message && <div role="group" aria-label="起步建议" className="mt-1 flex flex-wrap gap-1.5">
          {starters.map(([name,text])=><button key={name} type="button" title={text}
            className="rounded-lg bg-muted px-2 py-1.5 text-xs hover:bg-accent-soft hover:text-accent-deep"
            onClick={()=>{setMessage(text);composer.current?.focus();}}>{name}</button>)}
        </div>}
      </div>
      {settings}
      {pending.current?.inspect && !busy && <p className="text-xs" role="status">{retryBlocked
        ? "选区或版本已变化，请先读取原任务，或编辑需求后重新确认审稿范围。"
        : "原提交包含一次视觉审稿。请先读取任务，重试会沿用原提交编号和审稿范围。"}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={primary+" flex-1"} type="submit" disabled={blocked}>
          {pending.current?"重试原提交":"准备画布操作"}<ArrowUp aria-hidden size={15}/></button>
        {!!pending.current && !busy && <button className={button} type="button" onClick={()=>{pending.current=undefined;setRetryBlocked(false);setReload(n=>n+1);}}>编辑需求</button>}
      </div>
    </form>}
  </section>;
}
