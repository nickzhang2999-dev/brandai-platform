import { SolImageMeasurements, type InspirationCaseCard, type SolReferenceKey, type SolResearchCase } from "@brandai/contracts";
import { prisma } from "@brandai/db";
import { resolveLibrary } from "./library";
import { InspirationLibraryNotReady, SolReferenceImageUnavailable } from "./library-scope";
import { currentCases } from "./service";
import { inspirationEnabled } from "./config";
import { caseEmbeddingText, catalogKeywordScore } from "./catalog";
import { designEvidenceScore,paletteAndLightSimilarity } from "./sol-case-knowledge";
import { addKnownImageMeasurements,measurementKey } from "./sol-image-measurements";
import { readSnapshotImageMeasurements } from "./snapshot-image-measurements";
import { ApiException } from "../api-exception";
import { hashStudioPayload } from "../studio-generation-policy";
import { embeddingCacheProfile,rankEmbeddings,rankHybrid,type CachedEmbedding } from "./semantic";
import { readRetainedVectors } from "./sol-retained-vectors";
import { rankObservedImages } from "./sol-image-observations";

type Vectors={query:CachedEmbedding;items:Map<string,CachedEmbedding>};
export type SolImageQuery={key:SolReferenceKey;imageId:string} & (
  | {use?:"appearance";measurements:SolImageMeasurements}
  | {use:"reference_only"}
);
type DesignCaseHit=InspirationCaseCard & {matchedImageId?:string; matchedObservationId?:string; matchedObservationIds?:string[]};
type PhotoEvidence=ReturnType<typeof rankObservedImages>[number];
export function referenceSearchTerms(text:string) {
  const words=Array.from(new Intl.Segmenter("zh",{granularity:"word"}).segment(text))
    .filter(x=>x.isWordLike && x.segment.length>1).map(x=>x.segment);
  return [...new Set([text,...words])].slice(0,9);
}
export function sourceBackedImages(card:InspirationCaseCard) {
  const sources=new Set(card.sources.map(source=>source.sourceId));
  return card.images.filter(image=>image.sourceId && sources.has(image.sourceId));
}
export function legacyMeasurementCandidates(card:InspirationCaseCard) {
  return sourceBackedImages(card).slice(0,3);
}
export function rankDesignCases(cases:InspirationCaseCard[],query:string,limit:number,vectors?:Vectors) {
  const candidates=cases.filter(c=>c.analysisAllowed).map(c=>({caseId:c.caseId,card:c,allowed:true,
    keywordScore:designEvidenceScore(c,query),embedding:vectors?.items.get(c.caseId)}));
  const positives=new Set(vectors?rankEmbeddings(vectors.query,candidates).filter(v=>v.score>0).map(v=>v.caseId):[]);
  const eligible=candidates.filter(c=>c.keywordScore>0||positives.has(c.caseId));
  const ranked=rankHybrid(eligible.map(c=>positives.has(c.caseId)?c:{...c,embedding:undefined}),vectors?.query??null,limit);
  return ranked.cases.map(row=>row.card);
}

export function rankTextDesignCases(cases:InspirationCaseCard[],query:string,expanded:string,limit:number,vectors?:Vectors,
  requiredDetails?:readonly string[]):DesignCaseHit[] {
  const found = new Map<string, DesignCaseHit>();
  for (const hit of rankObservedImages(cases,query,requiredDetails)) {
    if (!found.has(hit.card.caseId)) {
      found.set(hit.card.caseId,{...hit.card,matchedImageId:hit.imageId,matchedObservationId:hit.claimIds[0],
        ...(hit.claimIds.length>1&&{matchedObservationIds:hit.claimIds})});
    }
  }
  const fallback = rankDesignCases(cases,expanded,limit,vectors);
  return [...found.values(),...fallback.filter(c=>!found.has(c.caseId))].slice(0,limit);
}

// Fuse independent ranks so a long paragraph cannot outweigh all image evidence by repeating a keyword.
export function rankVisualMatches(cards:InspirationCaseCard[],query:string,seed:SolImageMeasurements,
  measured:Map<string,Map<string,SolImageMeasurements>>,limit:number,requiredEvidence?:readonly PhotoEvidence[]):DesignCaseHit[] {
  const byCase=new Map<string,Map<string,string[]>>();
  for(const {card,imageId,claimIds} of requiredEvidence??[]) {
    const photos=byCase.get(card.caseId)??new Map<string,string[]>();
    photos.set(imageId,claimIds);
    byCase.set(card.caseId,photos);
  }
  const visuals=cards.flatMap(card=>{
    const images=measured.get(card.caseId);
    if(!card.analysisAllowed || !images)return [];
    let best:{imageId:string;score:number;claimIds?:string[]}|undefined;
    for(const {imageId} of sourceBackedImages(card)){
      const measurement=images.get(imageId);
      if(!measurement)continue;
      const score=paletteAndLightSimilarity(seed,measurement);
      const claimIds=byCase.get(card.caseId)?.get(imageId);
      // One photo supplies both the pixels and every required observation.
      if(!best || (Boolean(claimIds)===Boolean(best.claimIds) ? score>best.score : Boolean(claimIds)))
        best={imageId,score,claimIds};
    }
    return best?[{card,photo:best}]:[];
  }).sort((a,b)=>b.photo.score-a.photo.score||a.card.caseId.localeCompare(b.card.caseId));
  const scores=new Map(visuals.map(({card},i)=>[card.caseId,1/(61+i)]));
  // Keep general case context and only the image-specific evidence attached to this hit.
  const matchedEvidence=visuals.map(({card,photo})=>({
    ...card,claims:card.claims.filter(claim=>!claim.imageIds.length || claim.imageIds.includes(photo.imageId)),
  }));
  const lexical=rankDesignCases(matchedEvidence,query,visuals.length);
  for(const [i,c] of lexical.entries())scores.set(c.caseId,scores.get(c.caseId)!+1/(61+i));
  return visuals.sort((a,b)=>Number(Boolean(b.photo.claimIds))-Number(Boolean(a.photo.claimIds)) ||
    scores.get(b.card.caseId)!-scores.get(a.card.caseId)! || a.card.caseId.localeCompare(b.card.caseId))
    .slice(0,limit).map(({card,photo})=>{
      if(requiredEvidence && !photo.claimIds)return card;
      return {...card,matchedImageId:photo.imageId,...(photo.claimIds&&{matchedObservationId:photo.claimIds[0],
        ...(photo.claimIds.length>1&&{matchedObservationIds:photo.claimIds})})};
    });
}
async function matchPixels(ws:string,libraryId:string,allowed:InspirationCaseCard[],query:string,
  seed:Extract<SolImageQuery,{measurements:SolImageMeasurements}>,requiredEvidence?:readonly PhotoEvidence[]){
  const measured=await readSnapshotImageMeasurements(libraryId,allowed.map(c=>({caseId:c.caseId,revision:c.revision})));
  const candidateKeys=new Map(allowed.map(c=>{
    const version=hashStudioPayload([libraryId,c.caseId,c.revision]);
    const backed=sourceBackedImages(c), retained=measured.get(c.caseId);
    const images=new Map(backed.flatMap(({imageId})=>{
      const item=retained?.get(imageId);
      return item?[[imageId,item] as const]:[];
    }));
    measured.set(c.caseId,images);
    return [c.caseId,legacyMeasurementCandidates(c).filter(i=>!images.has(i.imageId)).map(i=>({
      imageId:i.imageId,key:measurementKey(libraryId,c.caseId,version,i.imageId)}))];
  }));
  const keys=[...candidateKeys.values()].flatMap(entries=>entries.map(entry=>entry.key));
  const cache=keys.length?await prisma.inspirationEmbedding.findMany({where:{workspaceId:ws,key:{in:keys}},select:{key:true,payloadJson:true}}):[];
  const indexed=new Map(cache.flatMap(entry=>{const p=SolImageMeasurements.safeParse(entry.payloadJson);return p.success?[[entry.key,p.data] as const]:[];}));
  for(const [caseId,entries] of candidateKeys){
    const images=measured.get(caseId)??new Map<string,SolImageMeasurements>();
    for(const {imageId,key} of entries){
      const measurement=indexed.get(key);
      if(measurement&&!images.has(imageId))images.set(imageId,measurement);
    }
    measured.set(caseId,images);
  }
  // A cold query can inspect six archived originals locally. Scaling the catalog must not scale per-turn decoding.
  const preferred=rankDesignCases(allowed,query,6);
  const coldCases=[...new Map([...preferred,...allowed].map(c=>[c.caseId,c])).values()]
    .filter(c=>!measured.get(c.caseId)?.size).map(card=>({card,imageId:sourceBackedImages(card)[0]?.imageId}));
  const evidenced=requiredEvidence??[];
  const casesWithMeasuredEvidence=new Set(evidenced.filter(({card,imageId})=>measured.get(card.caseId)?.has(imageId))
    .map(({card})=>card.caseId));
  const firstColdEvidence=new Map<string,PhotoEvidence>();
  for(const hit of evidenced){
    const caseId=hit.card.caseId;
    if(!casesWithMeasuredEvidence.has(caseId)&&!firstColdEvidence.has(caseId))firstColdEvidence.set(caseId,hit);
  }
  const coldPhotos=new Map<string,{card:InspirationCaseCard;imageId:string}>();
  for(const {card,imageId} of [...firstColdEvidence.values(),...evidenced,...coldCases]){
    if(imageId&&!measured.get(card.caseId)?.has(imageId))coldPhotos.set(JSON.stringify([card.caseId,imageId]),{card,imageId});
    if(coldPhotos.size===6)break;
  }
  for(const {card:c,imageId} of coldPhotos.values()){
    const images=measured.get(c.caseId);
    if(!images)continue;
    const image=sourceBackedImages(c).find(candidate=>candidate.imageId===imageId);
    if(!image)continue;
    const key={kind:"inspiration" as const,id:c.caseId,libraryId,version:hashStudioPayload([libraryId,c.caseId,c.revision])};
    const item:SolResearchCase={key,title:c.title,url:"",summary:"",industries:[],statements:[],sources:[],imageCount:c.images.length,nextOffset:null,
      images:[{...image,title:"",evidence:[]}]};
    try{
      await addKnownImageMeasurements(ws,item,true);
    }catch(error){
      if(!(error instanceof ApiException)||error.status!==404)throw error;
      // A candidate may have been removed between enumeration and decoding.
      measured.delete(c.caseId);
      continue;
    }
    const m=item.images[0]?.measurements;
    if(m)images.set(image.imageId,m);
  }
  return rankVisualMatches(allowed,query,seed.measurements,measured,6,requiredEvidence);
}
async function searchableCases(...scope:Parameters<typeof currentCases>) {
  const {hasActiveRelease,cases}=await currentCases(...scope);
  if(!hasActiveRelease)throw new InspirationLibraryNotReady();
  return cases;
}
export async function findDesignCases(ws:string,query:string,expanded:string,brand:string|undefined,exact=false,image?:SolImageQuery,
  requiredDetails?:readonly string[], depth?:"fast"|"deep"):Promise<DesignCaseHit[]> {
  if(!inspirationEnabled())throw new InspirationLibraryNotReady();
  const library=await resolveLibrary(ws);
  const eligible=(c:InspirationCaseCard)=>c.libraryId===library.id && c.analysisAllowed && (!brand||c.brandOrTeam.toLowerCase()===brand.toLowerCase());
  const lexical=image&&!query?[]:(await searchableCases(ws,undefined,undefined,{query:expanded,exactTitle:exact?query:undefined,brand})).filter(eligible);
  if(depth==="fast")return lexical.map(card=>({card,score:catalogKeywordScore(card,expanded)}))
    .filter(hit=>hit.score>0).sort((a,b)=>b.score-a.score || a.card.caseId.localeCompare(b.card.caseId))
    .slice(0,6).map(hit=>hit.card);
  if(exact){
    const named=lexical.filter(c=>c.title.toLowerCase()===query.toLowerCase()).sort((a,b)=>a.caseId.localeCompare(b.caseId)).slice(0,6);
    return requiredDetails?.length ? rankTextDesignCases(named,query,expanded,6,undefined,requiredDetails) : named;
  }
  if(image){
    if(image.key.kind!=="inspiration"||image.key.libraryId!==library.id)throw new SolReferenceImageUnavailable();
    const isCurrentSeed=(c:InspirationCaseCard)=>c.caseId===image.key.id && c.analysisAllowed &&
      hashStudioPayload([library.id,c.caseId,c.revision])===image.key.version &&
      sourceBackedImages(c).some(i=>i.imageId===image.imageId);
    const seed=await searchableCases(ws,library.id,[image.key.id]);
    if(!seed.some(isCurrentSeed))throw new SolReferenceImageUnavailable();
    let ranked:DesignCaseHit[];
    if(image.use==="reference_only"){
      ranked=rankTextDesignCases(lexical.filter(c=>c.caseId!==image.key.id),query,expanded,6,undefined,requiredDetails);
    }else{
      const pool=(await searchableCases(ws,library.id)).filter(eligible).slice(0,500);
      const candidates=[...new Map([...lexical,...pool].filter(c=>c.caseId!==image.key.id).map(c=>[c.caseId,c])).values()];
      const evidence=requiredDetails?.length?rankObservedImages(candidates,query,requiredDetails):undefined;
      ranked=await matchPixels(ws,library.id,candidates,expanded,image,evidence);
    }
    const fresh=await searchableCases(ws,library.id,[image.key.id,...ranked.map(c=>c.caseId)]);
    if(!fresh.some(isCurrentSeed))throw new SolReferenceImageUnavailable();
    return ranked.filter(c=>fresh.some(f=>eligible(f)&&f.caseId===c.caseId&&f.revision===c.revision&&
      (!c.matchedImageId || sourceBackedImages(f).some(i=>i.imageId===c.matchedImageId))));
  }
  const profile=embeddingCacheProfile();
  if(!profile)return rankTextDesignCases(lexical,query,expanded,6,undefined,requiredDetails);
  const q=(await readRetainedVectors(ws,library.id,profile,new Map([["query",query]]))).get("query");
  if(!q)return rankTextDesignCases(lexical,query,expanded,6,undefined,requiredDetails);

  // The bounded active pool enables recall with zero shared words. No image or query leaves DeepFlare on this path.
  const pool=(await searchableCases(ws,library.id)).filter(eligible).slice(0,500);
  const cases=[...new Map([...pool,...lexical].map(c=>[c.caseId,c])).values()];
  const items=await readRetainedVectors(ws,library.id,profile,new Map(cases.map(c=>[c.caseId,caseEmbeddingText(c)])));
  const ranked=rankTextDesignCases(cases,query,expanded,6,{query:q,items},requiredDetails);
  const fresh=await searchableCases(ws,library.id,ranked.map(c=>c.caseId));
  return ranked.filter(c=>fresh.some(f=>eligible(f)&&f.caseId===c.caseId&&f.revision===c.revision&&
    (!c.matchedImageId || sourceBackedImages(f).some(i=>i.imageId===c.matchedImageId))));
}
