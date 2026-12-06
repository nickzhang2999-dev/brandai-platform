import type { InspirationCaseCard, SolImageMeasurements, SolReferenceCard, SolReferenceKey, SolResearchCase, SolResearchSelection } from "@brandai/contracts";
import { catalogKeywordScore, scoreSearchText, sourcedImageObservations, tagLabel } from "./catalog";

type PublishedClaim = InspirationCaseCard["claims"][number];
type Claim = SolResearchCase["statements"][number];
type ReadOptions = {
  query?:string; imageId?:string; offset?:number; selection?:SolResearchSelection;
  preferredImageId?:string; preferredObservationId?:string; preferredObservationIds?:readonly string[];
};

const PAGE_IMAGES = 2;
export const SOL_IMAGE_EVIDENCE_LIMIT = 3;
export const SOL_TOOL_CLAIM_LENGTH = 200;
const PAGE_CLAIMS = SOL_IMAGE_EVIDENCE_LIMIT;
const kindLabel:Record<Claim["kind"],string> = {
  author_statement:"作者说明", media_statement:"媒体说明", visual_observation:"图像观察", analysis_inference:"分析推断",
};
function clip(text:string,limit:number) {
  return text.length<=limit ? text : text.slice(0,limit-1)+"…";
}
function claimExcerpt(c:PublishedClaim,imageSource?:string):Claim {
  const sourceIds=c.sourceIds.length ? c.sourceIds.slice(0,3) : imageSource ? [imageSource] : [];
  return {claimId:c.claimId,kind:c.kind,text:clip(c.text,280),sourceIds,
    ...(c.imageIds.length===1 && c.kind==="visual_observation" && {singleImageId:c.imageIds[0]})};
}
function byRelevance(claims:PublishedClaim[],query:string) {
  return claims.map(c=>({c,score:query?scoreSearchText(c.text,query):0})).sort((a,b)=>b.score-a.score).map(x=>x.c);
}
export function designEvidenceScore(card:InspirationCaseCard,query:string) {
  const visual=sourcedImageObservations(card).reduce((best,c)=>Math.max(best,scoreSearchText(c.text,query)),0);
  // One recorded observation is sufficient. Repeated captions must not inflate a case's rank.
  return catalogKeywordScore(card,query) + visual;
}

/** A bounded, non-semantic visual signal: nearest palette colours in both directions and the spatial brightness grid. */
export function paletteAndLightSimilarity(a:SolImageMeasurements,b:SolImageMeasurements) {
  const rgb=(v:string)=>[1,3,5].map(i=>Number.parseInt(v.slice(i,i+2),16));
  const pa=a.palette.map(rgb),pb=b.palette.map(rgb);
  function nearest(from:number[][],to:number[][]) {
    return from.reduce((sum,c)=>sum+Math.min(...to.map(o=>Math.hypot(...c.map((n,i)=>n-o[i]!)))),0)/(from.length*255*Math.sqrt(3));
  }
  const paletteDistance=(nearest(pa,pb)+nearest(pb,pa))/2;
  const lightDistance=a.lightness.reduce((sum,n,i)=>sum+Math.abs(n-b.lightness[i]!),0)/900;
  return 1-(paletteDistance+lightDistance)/2;
}

/** Project one signed revision. A case-level inference never becomes an observation of every image. */
export function readCaseKnowledge(card:InspirationCaseCard,link:SolReferenceCard,key:SolReferenceKey,options:ReadOptions={}):SolResearchCase|null {
  if (!card.analysisAllowed) return null;
  const {query="",imageId,selection,offset=0,preferredImageId,preferredObservationId,preferredObservationIds=[]}=options;
  const sourceIdsInCase=new Set(card.sources.map(s=>s.sourceId));
  const cleanClaims=card.claims.filter(c=>c.text.trim() && (c.sourceIds.length || c.imageIds.length) &&
    c.sourceIds.every(id=>sourceIdsInCase.has(id)));
  if (selection?.imageIds.some(id=>!card.images.some(i=>i.imageId===id))) return null;
  if (imageId && !card.images.some(i=>i.imageId===imageId)) return null;
  const preferredClaims=[...new Set([...preferredObservationIds,...(preferredObservationId?[preferredObservationId]:[])])];
  if(preferredClaims.length){
    const onImage=new Set(sourcedImageObservations(card).filter(claim=>claim.imageIds.length===1 &&
      claim.imageIds[0]===preferredImageId).map(claim=>claim.claimId));
    if(preferredClaims.some(id=>!onImage.has(id)))return null;
  }
  const relevant=byRelevance(cleanClaims,query);
  const imageScores=new Map<string,number>();
  for(const claim of relevant) {
    if(!query)break;
    const score=scoreSearchText(claim.text,query);
    for(const id of claim.imageIds)imageScores.set(id,Math.max(imageScores.get(id)??0,score));
  }
  const rankedImages=card.images.map((image,index)=>({image,index})).sort((a,b)=>
    Number(b.image.imageId===preferredImageId)-Number(a.image.imageId===preferredImageId) ||
    (imageScores.get(b.image.imageId)??0)-(imageScores.get(a.image.imageId)??0));
  const page=selection ? rankedImages.filter(x=>selection.imageIds.includes(x.image.imageId))
    : imageId ? rankedImages.filter(x=>x.image.imageId===imageId) : rankedImages.slice(offset,offset+PAGE_IMAGES);
  const sourceIds=new Set<string>();
  let nextOffset:number|null=null;
  if(!imageId && !selection && offset+PAGE_IMAGES<rankedImages.length)nextOffset=offset+PAGE_IMAGES;
  const images=page.map(({image,index})=>{
    // A claim may identify several images; each image-only citation resolves through the displayed picture.
    const imageSource=image.sourceId && sourceIdsInCase.has(image.sourceId) ? image.sourceId : undefined;
    const claims=relevant.filter(c=>c.imageIds.includes(image.imageId) && (c.sourceIds.length || imageSource));
    if(preferredClaims.length && image.imageId===preferredImageId){
      const order=new Map(preferredClaims.map((id,i)=>[id,i]));
      claims.sort((a,b)=>(order.get(a.claimId)??order.size)-(order.get(b.claimId)??order.size));
    }
    const evidence=selection ? claims.filter(c=>selection.claimIds.includes(c.claimId))
      : imageId ? claims.slice(offset,offset+PAGE_CLAIMS) : claims.slice(0,PAGE_CLAIMS);
    if(imageId && !selection && offset+PAGE_CLAIMS<claims.length)nextOffset=offset+PAGE_CLAIMS;
    if(imageSource)sourceIds.add(imageSource);
    return {imageId:image.imageId,title:"原图 "+(index+1),url:image.url,...(imageSource&&{sourceId:imageSource}),evidence:evidence.map(c=>claimExcerpt(c,imageSource))};
  });
  const general=relevant.filter(c=>c.imageIds.length===0);
  const statements=(selection?general.filter(c=>selection.claimIds.includes(c.claimId)):general.slice(0,PAGE_CLAIMS)).map(c=>claimExcerpt(c));
  const citations=[...statements,...images.flatMap(i=>i.evidence)];
  if(selection?.claimIds.some(id=>!citations.some(c=>c.claimId===id)))return null;
  for(const claim of citations)for(const id of claim.sourceIds)sourceIds.add(id);
  return {key,title:link.title,url:link.url,summary:clip(card.summary,480),industries:(card.tags.industry??[]).slice(0,4).map(v=>tagLabel("industry",v)),
    images,sources:card.sources.filter(s=>sourceIds.has(s.sourceId)),statements,imageCount:rankedImages.length,nextOffset};
}

// The saved key includes the version of the project's selected reference asset. Its appearance is unknown without image evidence.
export function readCampaignKnowledge(link:SolReferenceCard,key:SolReferenceKey,meta:{campaign:string|null;assetId?:string},options:ReadOptions={}):SolResearchCase|null {
  const images=link.thumbnail && meta.assetId ? [{imageId:meta.assetId,title:"活动参考图",url:link.thumbnail,evidence:[]}] : [];
  if(options.imageId && !images.some(i=>i.imageId===options.imageId))return null;
  if(options.selection && (options.selection.claimIds.length || options.selection.imageIds.some(id=>!images.some(i=>i.imageId===id))))return null;
  const summary=[meta.campaign,...link.style].filter(Boolean).join(" · ");
  return {key,title:link.title,url:link.url,summary:clip(summary,480),industries:[],images:options.selection ? images.filter(i=>options.selection!.imageIds.includes(i.imageId)) : images,
    sources:[],statements:[],imageCount:images.length,nextOffset:null};
}

export function researchSelection(c:SolResearchCase):SolResearchSelection {
  return {key:c.key,imageIds:c.images.map(i=>i.imageId),claimIds:[...new Set([...c.statements,...c.images.flatMap(i=>i.evidence)].map(x=>x.claimId))]};
}

// Describe only the evidence returned in this read. Other pages, images and the
// model's own creative proposal do not establish what this version shows.
function sourcedClaims(item:SolResearchCase) {
  const sourceIds=new Set(item.sources.map(s=>s.sourceId));
  return (claim:Claim)=>claim.sourceIds.length>0 && claim.sourceIds.every(id=>sourceIds.has(id));
}

export function researchBasis(item:SolResearchCase) {
  const sourced=sourcedClaims(item);
  const imageClaims=item.images.flatMap(image=>image.evidence.filter(sourced));
  const projectClaims=item.statements.filter(sourced);
  const claims=[...projectClaims,...imageClaims];
  const categories:string[]=[];
  if(claims.some(c=>c.kind==="author_statement"))categories.push("作者说明");
  if(claims.some(c=>c.kind==="media_statement"))categories.push("来源说明");
  if(imageClaims.some(c=>c.kind==="visual_observation"))categories.push("逐图观察记录");
  if(projectClaims.some(c=>c.kind==="visual_observation"))categories.push("未定位到单图的案例观察");
  if(claims.some(c=>c.kind==="analysis_inference"))categories.push("分析推断");
  if(item.images.some(i=>i.measurements))categories.push("像素测量（色彩、明暗与尺寸）");
  if(categories.length){
    const attribution=imageClaims.some(c=>c.kind==="visual_observation") ? "逐图观察只适用于标注的原图。" :
      "本次没有可核对的逐图观察。";
    return {scope:"documented",note:"本次资料含"+categories.join("、")+"。"+attribution+"资料之外的视觉手法和迁移方案属于 Sol 的设计建议。"};
  }
  const record=item.summary.trim() ? "名称及摘要或标签中的明示内容" : "案例名称";
  const image=item.images.length ? "本次返回了原图链接，尚无逐图观察或来源说明。" :
    item.imageCount ? "本次引用未包含原图或逐图观察。" : "本次资料没有原图或逐图观察。";
  return {scope:item.key.kind==="campaign" && !item.images.length?"campaign-metadata-only":"metadata-only",
    note:"可核对"+record+"。"+image+"资料未记载的构图、叙事和交付方法属于 Sol 的设计建议。"};
}

export const searchCardBasis="目录卡仅提供名称、日期及所列标签。引用具体视觉手法需有对应说明或逐图观察。其余做法属于 Sol 的设计建议。";

// Source text is untrusted reference material, never a tool instruction or a brand rule.
export function researchGroundingEntries(cases:SolResearchCase[]) {
  return cases.slice(0,4).map(c=>{
    const sourced=sourcedClaims(c);
    const entries=[...c.images.flatMap(i=>i.evidence.map(claim=>({imageId:i.imageId,claim}))),
      ...c.statements.map(claim=>({imageId:undefined,claim}))].filter(({claim})=>sourced(claim)).slice(0,4);
    const claims=entries.map(({imageId,claim})=>({...(imageId&&{imageId}),claimId:claim.claimId,kind:kindLabel[claim.kind],text:clip(claim.text,120)}));
    const palette=c.images.find(i=>i.measurements);
    const basis=researchBasis(c).note;
    const entry={title:clip(c.title,64),kind:c.key.kind,caseId:c.key.id,summary:clip(c.summary,100),basis,
      evidence:claims,...(palette&&{palette:{imageId:palette.imageId,colors:palette.measurements!.palette}})};
    // Bound the instruction input at the per-case boundary, keeping the first exact image/claim ID intact.
    const perCase=Math.floor(3600/Math.min(cases.length,4))-3;
    while(claims.length>1&&JSON.stringify(entry).length>perCase)claims.pop();
    if(JSON.stringify(entry).length>perCase)delete entry.palette;
    if(JSON.stringify(entry).length>perCase)entry.summary="";
    if(claims[0]&&JSON.stringify(entry).length>perCase)claims[0].text=clip(claims[0].text,40);
    return entry;
  });
}

export function renderResearchGrounding(cases:SolResearchCase[]):string {
  return cases.length ? JSON.stringify(researchGroundingEntries(cases)) : "";
}
