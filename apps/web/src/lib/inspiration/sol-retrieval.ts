import { SolImageMeasurements, type InspirationCaseCard, type SolReferenceKey, type SolResearchCase } from "@brandai/contracts";
import { prisma } from "@brandai/db";
import { resolveLibrary } from "./library";
import { InspirationLibraryNotReady } from "./library-scope";
import { currentCases } from "./service";
import { inspirationEnabled } from "./config";
import { caseEmbeddingText } from "./catalog";
import { designEvidenceScore,paletteAndLightSimilarity } from "./sol-case-knowledge";
import { addKnownImageMeasurements,measurementKey } from "./sol-image-measurements";
import { hashStudioPayload } from "../studio-generation-policy";
import { embeddingCacheProfile,rankEmbeddings,rankHybrid,type CachedEmbedding } from "./semantic";
import { readRetainedVectors } from "./sol-retained-vectors";

type Vectors={query:CachedEmbedding;items:Map<string,CachedEmbedding>};
export type SolImageQuery={key:SolReferenceKey;imageId:string;measurements:SolImageMeasurements};
export function rankDesignCases(cases:InspirationCaseCard[],query:string,limit:number,vectors?:Vectors) {
  const candidates=cases.filter(c=>c.analysisAllowed).map(c=>({caseId:c.caseId,card:c,allowed:true,
    keywordScore:designEvidenceScore(c,query),embedding:vectors?.items.get(c.caseId)}));
  const positives=new Set(vectors?rankEmbeddings(vectors.query,candidates).filter(v=>v.score>0).map(v=>v.caseId):[]);
  const eligible=candidates.filter(c=>c.keywordScore>0||positives.has(c.caseId));
  const ranked=rankHybrid(eligible.map(c=>positives.has(c.caseId)?c:{...c,embedding:undefined}),vectors?.query??null,limit);
  return ranked.cases.map(row=>row.card);
}

// Fuse independent ranks so a long paragraph cannot outweigh all image evidence by repeating a keyword.
export function rankVisualMatches(cards:InspirationCaseCard[],query:string,seed:SolImageMeasurements,measured:Map<string,SolImageMeasurements[]>,limit:number) {
  const rows=cards.filter(c=>c.analysisAllowed&&measured.get(c.caseId)?.length);
  const visuals=rows.map(c=>({c,score:Math.max(...measured.get(c.caseId)!.map(m=>paletteAndLightSimilarity(seed,m)))}))
    .sort((a,b)=>b.score-a.score||a.c.caseId.localeCompare(b.c.caseId));
  const scores=new Map(visuals.map((v,i)=>[v.c.caseId,1/(61+i)]));
  const lexical=rankDesignCases(rows,query,rows.length);
  for(const [i,c] of lexical.entries())scores.set(c.caseId,scores.get(c.caseId)!+1/(61+i));
  return [...rows].sort((a,b)=>scores.get(b.caseId)!-scores.get(a.caseId)!||a.caseId.localeCompare(b.caseId)).slice(0,limit);
}
async function matchPixels(ws:string,libraryId:string,pool:InspirationCaseCard[],query:string,seed:SolImageQuery){
  const allowed=pool.filter(c=>c.caseId!==seed.key.id);
  const candidateKeys=new Map(allowed.map(c=>{
    const version=hashStudioPayload([libraryId,c.caseId,c.revision]);
    return [c.caseId,c.images.slice(0,2).map(i=>measurementKey(libraryId,c.caseId,version,i.imageId))];
  }));
  const cache=await prisma.inspirationEmbedding.findMany({where:{workspaceId:ws,key:{in:[...candidateKeys.values()].flat()}},select:{key:true,payloadJson:true}});
  const indexed=new Map(cache.flatMap(entry=>{const p=SolImageMeasurements.safeParse(entry.payloadJson);return p.success?[[entry.key,p.data] as const]:[];}));
  const measured=new Map<string,SolImageMeasurements[]>();
  for(const c of allowed)measured.set(c.caseId,candidateKeys.get(c.caseId)!.flatMap(k=>indexed.has(k)?[indexed.get(k)!]:[]));
  // A cold query can inspect six archived originals locally. Scaling the catalog must not scale per-turn decoding.
  const preferred=rankDesignCases(allowed,query,6);
  const cold=[...new Map([...preferred,...allowed].map(c=>[c.caseId,c])).values()].filter(c=>!measured.get(c.caseId)?.length).slice(0,6);
  for(const c of cold){
    const image=c.images[0];
    if(!image)continue;
    const key={kind:"inspiration" as const,id:c.caseId,libraryId,version:hashStudioPayload([libraryId,c.caseId,c.revision])};
    const item:SolResearchCase={key,title:c.title,url:"",summary:"",industries:[],statements:[],sources:[],imageCount:c.images.length,nextOffset:null,
      images:[{...image,title:"",evidence:[]}]};
    await addKnownImageMeasurements(ws,item,true);
    const m=item.images[0]?.measurements;
    if(m)measured.set(c.caseId,[m]);
  }
  return rankVisualMatches(allowed,query,seed.measurements,measured,6);
}
async function searchableCases(...scope:Parameters<typeof currentCases>) {
  const {hasActiveRelease,cases}=await currentCases(...scope);
  if(!hasActiveRelease)throw new InspirationLibraryNotReady();
  return cases;
}
export async function findDesignCases(ws:string,query:string,expanded:string,brand:string|undefined,exact=false,image?:SolImageQuery):Promise<InspirationCaseCard[]> {
  if(!inspirationEnabled())throw new InspirationLibraryNotReady();
  const library=await resolveLibrary(ws);
  const eligible=(c:InspirationCaseCard)=>c.libraryId===library.id && c.analysisAllowed && (!brand||c.brandOrTeam.toLowerCase()===brand.toLowerCase());
  const lexical=image&&!query?[]:(await searchableCases(ws,undefined,undefined,{query:expanded,exactTitle:exact?query:undefined,brand})).filter(eligible);
  if(exact)return lexical.filter(c=>c.title.toLowerCase()===query.toLowerCase()).sort((a,b)=>a.caseId.localeCompare(b.caseId)).slice(0,6);
  if(image){
    if(image.key.kind!=="inspiration"||image.key.libraryId!==library.id)return [];
    const pool=(await searchableCases(ws,library.id)).filter(eligible).slice(0,500);
    const ranked=await matchPixels(ws,library.id,[...new Map([...lexical,...pool].map(c=>[c.caseId,c])).values()],expanded,image);
    const fresh=await searchableCases(ws,library.id,[image.key.id,...ranked.map(c=>c.caseId)]);
    if(!fresh.some(c=>c.analysisAllowed&&c.caseId===image.key.id&&hashStudioPayload([library.id,c.caseId,c.revision])===image.key.version&&c.images.some(i=>i.imageId===image.imageId)))return [];
    return ranked.filter(c=>fresh.some(f=>eligible(f)&&f.caseId===c.caseId&&f.revision===c.revision));
  }
  const profile=embeddingCacheProfile();
  if(!profile)return rankDesignCases(lexical,expanded,6);
  const q=(await readRetainedVectors(ws,library.id,profile,new Map([["query",query]]))).get("query");
  if(!q)return rankDesignCases(lexical,expanded,6);

  // The bounded active pool enables recall with zero shared words. No image or query leaves DeepFlare on this path.
  const pool=(await searchableCases(ws,library.id)).filter(eligible).slice(0,500);
  const cases=[...new Map([...pool,...lexical].map(c=>[c.caseId,c])).values()];
  const items=await readRetainedVectors(ws,library.id,profile,new Map(cases.map(c=>[c.caseId,caseEmbeddingText(c)])));
  const ranked=rankDesignCases(cases,expanded,6,{query:q,items});
  const fresh=await searchableCases(ws,library.id,ranked.map(c=>c.caseId));
  return ranked.filter(c=>fresh.some(f=>eligible(f)&&f.caseId===c.caseId&&f.revision===c.revision));
}
