import { prisma, type Prisma } from "@brandai/db";
import { SolReferenceKey, SolReferenceLookup, SolReferenceLookupIssue, SolResearchSelection, type SolResearchCase, type SolReferenceCard, type InspirationCaseCard } from "@brandai/contracts";
import { z } from "zod";
import { hashStudioPayload } from "./studio-generation-policy";
import { currentCases } from "./inspiration/service";
import { readCampaignKnowledge, readCaseKnowledge, SOL_IMAGE_EVIDENCE_LIMIT } from "./inspiration/sol-case-knowledge";
import { findDesignCases, referenceSearchTerms, sourceBackedImages, type SolImageQuery } from "./inspiration/sol-retrieval";
import { addKnownImageMeasurements } from "./inspiration/sol-image-measurements";
export { renderResearchGrounding } from "./inspiration/sol-case-knowledge";
import { ApiException } from "./api";

const PosterImageMatch = z.object({
  key:SolReferenceKey,imageId:SolResearchSelection.shape.imageIds.element,
  observationId:SolResearchSelection.shape.claimIds.element.optional(),
  observationIds:z.array(SolResearchSelection.shape.claimIds.element).min(1).max(SOL_IMAGE_EVIDENCE_LIMIT).optional(),
}).strict();
export const PosterSources = z.object({
  search: SolReferenceLookup, candidates: z.array(SolReferenceKey).max(6),
  selected: SolReferenceKey.nullable(), currentOnly: z.boolean(), alternative: z.literal(true).optional(),
  lookupIssue:SolReferenceLookupIssue.optional(),
  consulted:z.array(SolResearchSelection).max(4).optional(),
  imageMatches:z.array(PosterImageMatch).max(6).optional(),
});
export type PosterSources = z.infer<typeof PosterSources>;
export type PosterImageMatch = z.infer<typeof PosterImageMatch>;
type Db = Pick<Prisma.TransactionClient,"project">;
const projectFields = (workspaceId: string) => ({
  id:true, name:true, campaign:true, startDate:true, endDate:true, tags:true,
  assetLinks:{where:{kind:"REFERENCE",asset:{workspaceId,availableForGeneration:true,deprecatedAt:null,mimeType:{in:["image/png","image/jpeg","image/webp"] as string[]}}},
    select:{assetId:true,updatedAt:true,asset:{select:{storageKey:true,sizeBytes:true,generationVersionId:true,studioUploads:{select:{sha256:true},orderBy:{taskId:"asc"},take:1}}}},orderBy:{id:"asc" as const},take:1},
} as const);
type Campaign = Prisma.ProjectGetPayload<{select:ReturnType<typeof projectFields>}>;
const encode = encodeURIComponent;

function campaignCard(ws:string, p:Campaign):SolReferenceCard {
  const a=p.assetLinks[0];
  return {kind:"campaign",id:p.id,version:hashStudioPayload(p),title:p.name,style:p.tags.slice(0,8).map(t=>t.slice(0,100)),
    date:p.startDate?.toISOString().slice(0,10) ?? null,url:"/studio-editor?surface=canvas&workspaceId="+encode(ws)+"&projectId="+encode(p.id),
    thumbnail:a ? "/api/workspaces/"+encode(ws)+"/assets/"+encode(a.assetId)+"/raw" : null};
}
function inspirationCard(ws:string,c:InspirationCaseCard):SolReferenceCard {
  return {kind:"inspiration",id:c.caseId,libraryId:c.libraryId,version:hashStudioPayload([c.libraryId,c.caseId,c.revision]),
    title:c.title, date:null,style:Object.values(c.tags).flat().slice(0,8).map(t=>t.slice(0,100)),
    url:"/inspiration?"+new URLSearchParams({workspaceId:ws,q:c.title,caseId:c.caseId,libraryId:c.libraryId??ws,revision:String(c.revision)}),
    thumbnail:c.images[0]?.url??null};
}
export function asSourceKey(c:SolReferenceCard){return SolReferenceKey.parse({kind:c.kind,id:c.id,libraryId:c.libraryId,version:c.version});}
export function sameSource(a:z.infer<typeof SolReferenceKey>,b:z.infer<typeof SolReferenceKey>){
  return a.kind===b.kind && a.id===b.id && a.libraryId===b.libraryId && a.version===b.version;
}
// The caller has checked active workspace membership. Only public-facing project metadata and active case tags are projected.
export async function searchPosterSources(ws:string, projectId:string, search:SolReferenceLookup, now=new Date(),image?:SolImageQuery,
  requiredDetails?:readonly string[], depth?:"fast"|"deep"):Promise<PosterSources> {
  let cards:SolReferenceCard[];
  const imageMatches:PosterImageMatch[]=[];
  if(search.kind==="campaign"){
    const term=search.query.trim();
    const year=search.year;
    const start=year ? new Date(Date.UTC(year,0,1)) : undefined;
    const end=year ? new Date(Math.min(+now, Date.UTC(year+1,0,1))) : now;
    const literal=(s:string)=>s.replace(/[\\%_]/g,"\\$&");
    const contains=(s:string)=>({contains:literal(s),mode:"insensitive" as const});
    const equals=(s:string)=>({equals:literal(s),mode:"insensitive" as const});
    const activeDate:Prisma.ProjectWhereInput={startDate:{lt:end},...(start && {OR:[{endDate:{gte:start}},{endDate:null,startDate:{gte:start}}]})};
    const filters:Prisma.ProjectWhereInput[]=[
      year && search.mode ? activeDate : {OR:[{startDate:null},activeDate]},
    ];
    if(search.brand)filters.push({workspace:{name:equals(search.brand)}});
    if(search.product)filters.push({OR:[{product:contains(search.product)},{tags:{has:search.product}}]});
    if(search.campaignType)filters.push({OR:[{campaign:contains(search.campaignType)},{tags:{has:search.campaignType}}]});
    const find=(extra:Prisma.ProjectWhereInput,take:number)=>prisma.project.findMany({
      where:{workspaceId:ws,id:{not:projectId},archivedAt:null,AND:[...filters,extra]},
      select:projectFields(ws),orderBy:[{startDate:{sort:"desc",nulls:"last"}},{id:"asc"}],take});
    // A title match outranks even more recent projects sharing the same words.
    let matches=term ? await find({OR:[{name:equals(term)},{campaign:equals(term)}]},6) : [];
    if(!matches.length && search.mode!=="exact" && term){
    const terms=search.mode==="fuzzy" ? referenceSearchTerms(term) : [term];
      matches=await find({OR:terms.flatMap(t=>[{name:contains(t)},{campaign:contains(t)},{tags:{has:t}},
        ...(search.mode==="fuzzy"?[{description:contains(t)},{product:contains(t)}]:[])])},48);
      if(search.mode==="fuzzy"){
        const score=(p:Campaign)=>terms.reduce((n,t)=>n+Number([p.name,p.campaign,...p.tags].join(" ").toLowerCase().includes(t.toLowerCase())),0);
        matches.sort((a,b)=>score(b)-score(a));
      }
    }else if(!term && search.mode==="structured"){
      const current=await prisma.project.findFirst({where:{id:projectId,workspaceId:ws,archivedAt:null},select:{product:true,tags:true}});
      if(current){
        const related:Prisma.ProjectWhereInput[]=[];
        if(current.product)related.push({product:equals(current.product)});
        if(current.tags.length)related.push({tags:{hasSome:current.tags}});
        matches=related.length?await find({OR:related},6):[];
        if(!matches.length)matches=await find({},6);
      }
    }
    cards=matches.slice(0,6).map(p=>campaignCard(ws,p));
  } else {
    const term=search.query.trim();
    const terms=search.mode==="fuzzy"?referenceSearchTerms(term):[term];
    const expanded=[...new Set([...terms,...(requiredDetails??[])])].join(" ");
    cards=(await findDesignCases(ws,term,expanded,search.brand,search.mode==="exact",image,requiredDetails,depth)).map(c=>{
      const card=inspirationCard(ws,c);
      if(c.matchedImageId)imageMatches.push({
        key:asSourceKey(card),imageId:c.matchedImageId,...(c.matchedObservationId&&{observationId:c.matchedObservationId}),
        ...(c.matchedObservationIds&&{observationIds:c.matchedObservationIds}),
      });
      return card;
    });
  }
  const candidates=cards.map(asSourceKey);
  const one=cards.length===1 && !(search.year && !cards[0]!.date);
  return {search,candidates,selected:one?candidates[0]!:null,currentOnly:false,...(imageMatches.length && {imageMatches})};
}
export async function liveSourceCards(db:Db, ws:string, projectId:string, keys:PosterSources["candidates"], imageMatches?:readonly PosterImageMatch[]){
  if(!keys.length)return [];
  const ids=keys.filter(k=>k.kind==="campaign"&&k.id!==projectId).map(k=>k.id);
  const cards:SolReferenceCard[]=ids.length ? (await db.project.findMany({where:{workspaceId:ws,id:{in:ids},archivedAt:null},
    select:projectFields(ws)})).map(p=>campaignCard(ws,p)) : [];
  const cases=keys.filter(k=>k.kind==="inspiration");
  for(const library of new Set(cases.map(k=>k.libraryId))){
    try {
      const current=await currentCases(ws,library,cases.filter(k=>k.libraryId===library).map(k=>k.id));
      for(const c of current.cases){
        if(!c.analysisAllowed)continue;
        const card=inspirationCard(ws,c);
        const match=imageMatches?.find(entry=>sameSource(entry.key,card));
        if(!match){cards.push(card);continue;}
        const image=sourceBackedImages(c).find(i=>i.imageId===match.imageId);
        if(image)cards.push({...card,thumbnail:image.url});
      }
    } catch(e){if(!(e instanceof ApiException) || ![403,404,409].includes(e.status))throw e;}
  }
  return keys.flatMap(k=>cards.filter(c=>sameSource(k,c)));
}
export async function sourceView(db:Db,ws:string,projectId:string,s:PosterSources) {
  const cards=s.currentOnly ? [] : await liveSourceCards(db,ws,projectId,s.candidates,s.imageMatches);
  const selected=cards.find(c=>s.selected&&sameSource(c,s.selected))??null;
  let stale=!!s.selected&&!selected&&!s.currentOnly;
  let research:SolResearchCase[]=[];
  if(!stale && !s.currentOnly && s.consulted?.length){
    try{research=await requireResearchEvidence(db,ws,projectId,s);}
    catch(e){if(!(e instanceof ApiException)||![403,404,409].includes(e.status))throw e; stale=true;}
  }
  return {search:s.search,candidates:cards,selected,stale,currentOnly:s.currentOnly,
    ...(!s.currentOnly && !stale && !s.candidates.length && s.lookupIssue && {lookupIssue:s.lookupIssue}),
    ...(s.consulted?.length&&{research})};
}
const staleRecord=()=>new ApiException(409,"引用的案例、图像或依据已变更，请重新查阅。");
export type ReferenceEvidenceReadOptions = { measurements?: boolean; imageMatches?:readonly PosterImageMatch[] };

/** Both sides of a comparison are current, within this active project's scope, or the complete read fails. */
export async function readReferenceEvidence(db:Db,ws:string,projectId:string,keys:SolReferenceKey[],query="",imageId?:string,offset=0,selections?:SolResearchSelection[],options:ReferenceEvidenceReadOptions={}):Promise<SolResearchCase[]> {
  if(!keys.length)return [];
  if(keys.length>4 || (imageId && keys.length!==1) || !Number.isSafeInteger(offset) || offset<0)throw staleRecord();
  if(!await db.project.findFirst({where:{id:projectId,workspaceId:ws,archivedAt:null},select:{id:true}}))throw staleRecord();
  const results:SolResearchCase[]=[];
  const projects=keys.filter(k=>k.kind==="campaign" && k.id!==projectId);
  if(projects.length){
    const rows=await db.project.findMany({where:{id:{in:projects.map(k=>k.id)},workspaceId:ws,archivedAt:null},select:projectFields(ws)});
    for(const row of rows){
      const card=campaignCard(ws,row), key=projects.find(k=>sameSource(k,card));
      if(!key)continue;
      const found=readCampaignKnowledge(card,key,{campaign:row.campaign,assetId:row.assetLinks[0]?.assetId},
        {imageId,offset,selection:selections?.find(s=>sameSource(s.key,key))});
      if(found)results.push(found);
    }
  }
  const inspirations=keys.filter(k=>k.kind==="inspiration");
  for(const library of new Set(inspirations.map(k=>k.libraryId))){
    const libraryKeys=inspirations.filter(k=>k.libraryId===library);
    const {cases}=await currentCases(ws,library,libraryKeys.map(k=>k.id));
    for(const c of cases){
      const card=inspirationCard(ws,c),key=libraryKeys.find(k=>sameSource(k,card));
      if(!key)continue;
      const selection=selections?.find(s=>sameSource(s.key,key));
      const match=!imageId ? options.imageMatches?.find(entry=>sameSource(entry.key,key) &&
        (!selection || selection.imageIds.includes(entry.imageId))) : undefined;
      if(match && !sourceBackedImages(c).some(i=>i.imageId===match.imageId))throw staleRecord();
      const observationId=match?.observationId;
      const found=readCaseKnowledge(c,card,key,{query,imageId,offset,preferredImageId:match?.imageId,
        preferredObservationId:observationId && (!selection || selection.claimIds.includes(observationId)) ? observationId : undefined,
        preferredObservationIds:match?.observationIds,
        selection});
      if(found)results.push(found);
    }
  }
  const ordered=keys.map(k=>{const found=results.find(c=>sameSource(c.key,k)); if(!found)throw staleRecord(); return found;});
  if(options.measurements!==false){
    for(const c of ordered)await addKnownImageMeasurements(ws,c,!selections);
  }
  // Image lookup/decoding can overlap a withdrawal. Revalidate all references as a set before returning.
  if((await liveSourceCards(db,ws,projectId,keys,options.imageMatches)).length!==keys.length)throw staleRecord();
  return ordered;
}
export async function requireResearchEvidence(db:Db,ws:string,projectId:string,s:PosterSources|undefined){
  if(!s || s.currentOnly || !s.consulted?.length)return [];
  return readReferenceEvidence(db,ws,projectId,s.consulted.map(c=>c.key),"",undefined,0,s.consulted,{imageMatches:s.imageMatches});
}
export async function requireSelectedResearch(db:Db,ws:string,p:string,s:PosterSources|undefined) {
  if(!s||s.currentOnly)return {source:null,evidence:[]};
  const key=s.selected;
  if(!key)throw new ApiException(409,"请选择参考，或选择仅用当前项目资料。");
  const [card]=await liveSourceCards(db,ws,p,[key],s.imageMatches);
  if(!card)throw new ApiException(409,"参考来源已更新或撤回，请重新选择参考。");
  const evidence=await requireResearchEvidence(db,ws,p,s);
  return {source:card,evidence};
}

export async function requireSelectedSource(db:Db,ws:string,p:string,s:PosterSources|undefined) {
  return (await requireSelectedResearch(db,ws,p,s)).source;
}
