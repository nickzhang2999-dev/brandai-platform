import type { OwnedCanvasDocument as Doc, OwnedCanvasItem as Item } from "../../lib/owned-canvas-model";
import { getSceneFlags } from "../../lib/owned-canvas-operations";
import { readOwnedVariants, variantSizes } from "../../lib/owned-canvas-variants";
import { isProofText, proofTextPlacement } from "./sol-proof-scenes";

export type SetProof = { id:string; label:string; dimensions:string; hidden:boolean; issues:string[] };

// Match actual visible content, never infer approval from a name or hash.
// Repeated strings and duplicate instances of an asset count independently.
function same(a:string[], b:string[]) {
  if(a.length!==b.length)return false;
  const other=[...b].sort();
  return [...a].sort().every((value,i)=>value===other[i]);
}

export function checkProofSet(doc:Doc, id:string):SetProof[] {
  const entries = readOwnedVariants(doc);
  const master = entries.find(e=>e.frame===id)?.master ?? id;
  const linked = entries.filter(e=>e.master===master);
  if(!linked.length)return [];
  const byId = new Map(doc.items.map(i=>[i.id,i]));
  const flags = getSceneFlags(doc.items);
  const children = new Map<string,Item[]>();
  for(const item of doc.items) {
    if(!item.frameId || !item.opacity || flags.get(item.id)?.hidden)continue;
    const list=children.get(item.frameId) ?? [];
    list.push(item);
    children.set(item.frameId,list);
  }
  function inspect(key:string) {
    const frame=byId.get(key)!;
    const hidden=!!flags.get(key)?.hidden || !frame.opacity;
    const items=hidden ? [] : children.get(key) ?? [];
    const text=items.filter(isProofText);
    const photos=items.filter(i=>i.kind==="image" && proofTextPlacement(i,frame)!=="outside");
    const sources=photos.map(i=>JSON.stringify([i.assetId,i.assetSha256,i.url]));
    const copy=text.filter(t=>proofTextPlacement(t,frame)!=="outside");
    return {frame,hidden,sources,photos,copy,clipped:text.some(t=>proofTextPlacement(t,frame)!=="inside")};
  }
  const original=inspect(master);
  function row(key:string, label:string, size?:{w:number;h:number}):SetProof {
    const info=key===master ? original : inspect(key);
    const {frame,hidden,photos,copy,clipped}=info;
    const issues:string[]=[];
    if(hidden)issues.push("画框不可见");
    else {
      if(size && (frame.w!==size.w || frame.h!==size.h))issues.push("尺寸有变");
      if(clipped)issues.push("文字超出画框");
      if(!photos.length && !copy.length)issues.push("没有可见图文");
      if(photos.some(i=>!i.assetId || !i.assetSha256))issues.push("图片来源需核对");
      if(key!==master && !original.hidden) {
        const link=linked.find(e=>e.frame===key)!;
        if(!same(copy.map(i=>i.text!),original.copy.map(i=>i.text!)) ||
           link.texts.some(pair=>!copy.some(i=>i.id===pair.to) ||
             !original.copy.some(i=>i.id===pair.from) || byId.get(pair.from)?.text!==byId.get(pair.to)?.text))
          issues.push("文案与母稿有差异");
        if(!same(info.sources,original.sources))issues.push("用图与母稿有差异");
      }
    }
    return {id:key,label,dimensions:Math.round(frame.w)+" × "+Math.round(frame.h),hidden,issues};
  }
  return [row(master,"母稿"),...linked.map(e=>row(e.frame,variantSizes[e.size].label,variantSizes[e.size]))];
}
