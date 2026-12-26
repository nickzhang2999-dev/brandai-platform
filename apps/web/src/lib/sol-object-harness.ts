import { SolCanvasQuery, SolObjectBatch, type canvasEndState } from "@brandai/contracts";
import { expandSelection, getSceneFlags, moveItems, type OwnedSceneFlags } from "./owned-canvas-operations";
import { validateOwnedCanvasItems, type OwnedCanvasDocument, type OwnedCanvasItem } from "./owned-canvas-model";
import { frameClipConflict } from "./sol-object-frame-impact";
import { solFrameLayout, type SolObjectDraft } from "./sol-object-layout";

const degreesOf=(radians:number)=>Number((radians*180/Math.PI).toFixed(9));

function summary(item:OwnedCanvasItem,page:string) {
  return {id:item.id,kind:item.kind,parentId:item.groupId ?? item.frameId ?? page,frameId:item.frameId ?? null,
    label:item.text?.slice(0,80) ?? item.shape ?? (item.imageNumber ? "图片 "+item.imageNumber : item.kind)};
}
export function solObjectCandidates(doc:OwnedCanvasDocument,ids:readonly string[]){
  const byId=new Map(doc.items.map(item=>[item.id,item]));
  const flags=getSceneFlags(doc.items);
  return ids.flatMap(id=>{
    const item=byId.get(id),state=flags.get(id);
    return item && state && !state.hidden && !state.locked ? [{...summary(item,doc.pageId),x:item.x,y:item.y}] : [];
  });
}
function layoutParent(items:OwnedCanvasItem[],item:OwnedCanvasItem){
  if(item.rotation || item.groupId || !item.frameId || ["frame","stroke"].includes(item.kind))return;
  return items.find(i=>i.id===item.frameId && i.kind==="frame" && !i.rotation && !i.groupId);
}
function actions(items:OwnedCanvasItem[],item:OwnedCanvasItem){
  return ["move","rotate","opacity",...(layoutParent(items,item)?["frame-layout"]:[]),...(item.kind==="stroke"?[]:["resize"]),...(item.kind==="text"?["text","typography"]:[])];
}
function moveScope(items:OwnedCanvasItem[],id:string,flags:Map<string,OwnedSceneFlags>){
  const ids=expandSelection(items,[id]);
  const protectedIds=ids.filter(target=>flags.get(target)?.locked||flags.get(target)?.hidden);
  return {count:ids.length,ids:ids.slice(0,16),protectedIds:protectedIds.slice(0,16)};
}
export function querySolObjects(doc:OwnedCanvasDocument,raw:unknown,selectedIds:readonly string[]){
  const parsed=SolCanvasQuery.safeParse(raw);
  if(!parsed.success)return {status:"invalid_query"};
  const q=parsed.data;
  if(q.mode==="overview"){
    const counts:Record<string,number>={};
    for(const item of doc.items)counts[item.kind]=(counts[item.kind]??0)+1;
    return {status:"ok",scope:"geometry",counts,selectedIds,editable:!doc.warnings.length,pageId:doc.pageId};
  }
  if(q.mode==="find"){
    const matches=doc.items.filter(i=>(!q.kind||i.kind===q.kind) && (!q.parentId||[i.groupId,i.frameId,summary(i,doc.pageId).parentId].includes(q.parentId)) &&
      (!q.text||i.text?.toLowerCase().includes(q.text.toLowerCase())));
    const start=q.offset??0;
    return {status:"ok",items:matches.slice(start,start+16).map(i=>summary(i,doc.pageId)),nextOffset:start+16<matches.length?start+16:null};
  }
  const i=doc.items.find(x=>x.id===q.id);
  if(!i)return {status:"object_missing",id:q.id};
  const scene=getSceneFlags(doc.items),flags=scene.get(i.id)!;
  const moveImpact=moveScope(doc.items,i.id,scene);
  const start=q.textOffset??0;
  return {status:"ok",...summary(i,doc.pageId),...flags,stackIndex:doc.items.indexOf(i),moveImpact,x:i.x,y:i.y,width:i.w,height:i.h,degrees:degreesOf(i.rotation),opacity:i.opacity,
    text:i.text?.slice(start,start+1024),nextTextOffset:i.text && start+1024<i.text.length?start+1024:null,
    fontSize:i.fontSize,fontFamily:i.fontFamily,fontWeight:i.fontWeight,fontStyle:i.fontStyle,textAlign:i.textAlign,
    letterSpacing:i.letterSpacing,lineHeight:i.lineHeight,fill:i.fill,stroke:i.stroke,strokeWidth:i.strokeWidth,shape:i.shape,
    crop:i.crop,flipX:i.flipX,flipY:i.flipY,capabilities:doc.warnings.length||flags.hidden||flags.locked?[]:actions(doc.items,i)
      .filter(action=>action!=="move"||(!moveImpact.protectedIds.length && moveImpact.count<=32))};
}
export function solObjectReadback(doc:OwnedCanvasDocument,ids:readonly string[]){
  const byId=new Map(doc.items.map(item=>[item.id,item]));
  return ids.map(id=>{
    const i=byId.get(id);
    if(!i)throw new Error("画布回读缺少已保存对象。");
    return {...summary(i,doc.pageId),x:i.x,y:i.y,width:i.w,height:i.h,degrees:degreesOf(i.rotation),
      opacity:i.opacity,text:i.text?.slice(0,120),size:i.fontSize,align:i.textAlign,weight:i.fontWeight,color:i.fill};
  });
}

// Operations only replace top-level fields. Reverse moves/rotations can leave
// roundoff in world coordinates even when the intended displacement is zero.
function netEdit(before:OwnedCanvasItem,after:OwnedCanvasItem) {
  if(before===after)return before;
  for(const key of Object.keys(after) as (keyof OwnedCanvasItem)[]){
    if((key==="x" || key==="y") && Math.abs(before[key]-after[key])<=1e-8)continue;
    if(before[key]!==after[key])return after;
  }
  return before;
}

type Goals=ReturnType<typeof canvasEndState>;
function center({x,y,w,h,rotation:r}:OwnedCanvasItem){
  return {x:x+(w*Math.cos(r)-h*Math.sin(r))/2,y:y+(w*Math.sin(r)+h*Math.cos(r))/2};
}

// Compare the combined terminal result, including indirect group/frame changes.
// Return bounded numeric feedback for one violation so DSH can correct in-budget.
function goalConflict(before:OwnedCanvasItem[],after:OwnedCanvasItem[],ops:SolObjectBatch,affected:string[],goals:NonNullable<Goals>){
  const conflict=(id:string,field:string,expected:unknown,actual:unknown)=>({
    ok:false as const,code:"goal_mismatch" as const,id,field,expected,actual,
    hint:"按最终状态修正整组操作。degrees 是绝对角度，move 是相对位移。无法满足时请澄清。"});
  if(goals.onlyTargets){
    const extra=[...ops.map(op=>op.id),...affected].find(id=>!goals.ids.includes(id));
    if(extra)return conflict(extra,"onlyTargets",goals.ids,extra);
  }
  for(const id of goals.ids){
    const old=before.find(item=>item.id===id),current=after.find(item=>item.id===id);
    if(!old || !current)return conflict(id,"target","present","missing");
    if(goals.degrees!==undefined && Math.abs(degreesOf(current.rotation)-goals.degrees)>1e-8)
      return conflict(id,"degrees",goals.degrees,degreesOf(current.rotation));
    if(goals.keepSize && (Math.abs(old.w-current.w)>1e-8 || Math.abs(old.h-current.h)>1e-8))
      return conflict(id,"size",{width:old.w,height:old.h},{width:current.w,height:current.h});
    if(goals.keepCenter){
      const a=center(old),b=center(current);
      if(Math.hypot(b.x-a.x,b.y-a.y)>1e-8)return conflict(id,"center",a,b);
    }
  }
}

export function previewSolObjects(doc:OwnedCanvasDocument,raw:unknown,goals?:Goals,draft?:SolObjectDraft) {
  const parsed=SolObjectBatch.safeParse(raw);
  if(!parsed.success)return {ok:false as const,code:"invalid_parameters",paths:parsed.error.issues.map(x=>x.path)};
  if(doc.warnings.length)return {ok:false as const,code:"unsupported_document"};
  let items=doc.items;
  const flags=getSceneFlags(items);
  for(let index=0;index<parsed.data.length;index++){
    const op=parsed.data[index]!;
    const item=items.find(i=>i.id===op.id);
    if(!item)return {ok:false as const,code:"object_missing",index,id:op.id};
    const moveImpact=op.action==="move"?moveScope(items,op.id,flags):undefined;
    if(flags.get(op.id)?.locked||flags.get(op.id)?.hidden||moveImpact?.protectedIds.length)
      return {ok:false as const,code:"object_protected",index,id:op.id,moveImpact,
        hint:"目标或联动对象已锁定或隐藏。请保留受保护内容，改用可用的独立操作后重新预演。"};
    if(!actions(items,item).includes(op.action))return {ok:false as const,code:"unsupported_action",index,id:op.id};
    try{
      if(op.action==="move")items=moveItems(items,[op.id],{x:op.dx,y:op.dy});
      else {
        const patch:Partial<OwnedCanvasItem>={};
        switch(op.action){
          case "rotate":{
            const angle=op.degrees*Math.PI/180;
            const centerOffset=(r:number)=>({x:(item.w*Math.cos(r)-item.h*Math.sin(r))/2,
              y:(item.w*Math.sin(r)+item.h*Math.cos(r))/2});
            const before=centerOffset(item.rotation),after=centerOffset(angle);
            Object.assign(patch,{rotation:angle,x:item.x+before.x-after.x,y:item.y+before.y-after.y});
            break;
          }
          case "frame-layout":{
            const layout=solFrameLayout(layoutParent(items,item)!,item,op,draft);
            if(!layout)return {ok:false as const,code:"outside_frame",index,id:op.id};
            if(layout.native){
              // Re-enter through the ordinary operation checks, including the
              // batch limit, move scope, protection and per-step validation.
              parsed.data.splice(index,1,...layout.native);
              const checked=SolObjectBatch.safeParse(parsed.data);
              if(!checked.success)return {ok:false as const,code:"invalid_parameters",paths:checked.error.issues.map(x=>x.path)};
              index--;
              continue;
            }
            parsed.data[index]=layout.op;
            Object.assign(patch,layout.box);
            break;
          }
          case "resize":patch.w=op.width;patch.h=op.height;break;
          case "opacity":patch.opacity=op.value;break;
          case "text":patch.text=op.value;break;
          case "typography":
            if(op.size!==undefined)patch.fontSize=op.size;
            if(op.align)patch.textAlign=op.align;
            if(op.weight)patch.fontWeight=op.weight;
            if(op.color)patch.fill=op.color;
            if(!Object.keys(patch).length)return {ok:false as const,code:"empty_style",index};
            break;
        }
        if(Object.entries(patch).some(([field,value])=>item[field as keyof OwnedCanvasItem]!==value))
          items=items.map(i=>i.id===op.id?{...i,...patch}:i);
      }
      validateOwnedCanvasItems(items,doc.pageId);
    }catch{return {ok:false as const,code:"invalid_geometry",index,id:op.id};}
  }
  items=items.map((item,n)=>netEdit(doc.items[n]!,item));
  const affected=items.filter((i,n)=>i!==doc.items[n]).map(i=>i.id);
  if(affected.length>32)return {ok:false as const,code:"too_many_affected",count:affected.length};
  if(goals){
    const violation=goalConflict(doc.items,items,parsed.data,affected,goals);
    if(violation)return violation;
  }
  const conflict=frameClipConflict(doc.items,items,flags);
  if(conflict)return conflict;
  return {ok:true as const,document:{...doc,items},affected,operations:parsed.data};
}
