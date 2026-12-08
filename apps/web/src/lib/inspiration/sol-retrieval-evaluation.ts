import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { InspirationCaseCard, SolImageMeasurements } from "@brandai/contracts";
import { z } from "zod";
import { caseEmbeddingText,catalogKeywordScore } from "./catalog";
import { embeddingCacheProfile,embeddingSpace,rankEmbeddings,validVector,type CachedEmbedding } from "./semantic";
import { SOL_IMAGE_EVIDENCE_LIMIT } from "./sol-case-knowledge";
import { rankObservedImages } from "./sol-image-observations";
import { readRetainedVectors } from "./sol-retained-vectors";
import { rankTextDesignCases,rankVisualMatches,referenceSearchTerms,sourceBackedImages } from "./sol-retrieval";

const id=z.string().min(1).max(128);
const score=z.number().finite();
const sha256=z.string().regex(/^[a-f0-9]{64}$/);
const caseInput=z.object({revision:z.number().int().positive(),inputSha256:sha256}).strict();
const methodNames=["keyword","vector","imageText","rerank"] as const;
type Method=typeof methodNames[number];
const imageJudgment=z.object({caseId:id,imageId:id,relevant:z.boolean()}).strict();
const query=z.object({id,query:z.string().max(256),image:z.object({caseId:id,imageId:id}).optional(),relevant:z.array(id).min(1).max(500),
  imageUse:z.enum(["appearance","reference_only"]).optional(),
  requiredPhotoDetails:z.array(z.string().trim().min(1).max(60).regex(/[\p{L}\p{N}]/u)).min(1).max(SOL_IMAGE_EVIDENCE_LIMIT).optional(),
  imageJudgments:z.array(imageJudgment).max(1000).optional()})
  .refine(q=>!q.imageUse || !!q.image)
  .refine(q=>q.imageUse!=="reference_only" || /[\p{L}\p{N}]/u.test(q.query));
const usage=z.object({latencyMs:z.number().finite().nonnegative().optional(),totalCost:z.number().finite().nonnegative().optional(),
  currency:z.string().regex(/^[A-Z]{3}$/).optional()}).refine(
    value=>(value.totalCost===undefined)===(value.currency===undefined) && (value.latencyMs!==undefined || value.totalCost!==undefined)
  ).optional();
export const RetrievalExperiment=z.object({
  workspaceId:id,projectId:id,userId:id,libraryId:id.optional(),corpusSha256:sha256.optional(),judgmentsSha256:sha256.optional(),
  queries:z.array(query).max(100).default([]),
  // These are optional receipts from a separately approved run on this exact corpus. This evaluator never calls a model.
  embeddings:z.object({providerRunId:id,usage,space:id,dimensions:z.number().int().min(1).max(4096),
    corpusSha256:sha256.optional(),caseInputs:z.record(caseInput).optional(),queryHandles:z.record(id).optional(),
    queries:z.record(z.array(score)),cases:z.record(z.array(score))}).optional(),
  reranker:z.object({providerRunId:id,usage,format:z.literal("scoped-handles-v1").optional(),
    queries:z.record(z.object({queryHandle:id.optional(),input:z.array(id).max(20),inputSha256:sha256.optional(),scores:z.record(score)}))}).optional(),
}).strict();
export type RetrievalExperiment=z.infer<typeof RetrievalExperiment>;
type ResearchQuery=RetrievalExperiment["queries"][number];
export function appearanceSeed(query:ResearchQuery) {
  return query.imageUse==="reference_only" ? undefined : query.image;
}
export function requiredAppearanceEvidence(query:ResearchQuery,candidates:InspirationCaseCard[]) {
  if(!appearanceSeed(query) || !query.requiredPhotoDetails)return undefined;
  return rankObservedImages(candidates,query.query.trim(),query.requiredPhotoDetails);
}
type Measurements=Map<string,Map<string,SolImageMeasurements>>;
type TextCandidateIds=ReadonlyMap<string,ReadonlySet<string>>;
export type PrivateRerankShortlist={queryHandle:string;input:string[];inputSha256:string};
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function researchQueryHandle(args:Pick<RetrievalExperiment,"workspaceId"|"projectId"|"userId">,corpus:string,q:RetrievalExperiment["queries"][number]){
  const input:unknown[]=["sol-rerank-v1",corpus,args.workspaceId,args.projectId,args.userId,q.id,q.query,q.image?.caseId??null,q.image?.imageId??null];
  // Preserve existing appearance receipts; different evidence requirements must never reuse them.
  if(q.imageUse==="reference_only" || q.requiredPhotoDetails?.length)input.push(q.imageUse??"appearance",q.requiredPhotoDetails??[]);
  return digest(input);
}
export function researchJudgmentsFingerprint(args:Pick<RetrievalExperiment,"workspaceId"|"projectId"|"userId"|"queries">,corpus:string){
  const labeledQueries=args.queries.map(q=>{
    const row:unknown[]=[researchQueryHandle(args,corpus,q),[...new Set(q.relevant)].sort()];
    // A case-only study retains its original fingerprint.
    if(q.imageJudgments?.length)row.push(q.imageJudgments.map(label=>JSON.stringify([label.caseId,label.imageId,label.relevant])).sort());
    return row;
  });
  return digest(["sol-retrieval-judgments-v1",corpus,labeledQueries]);
}
export function researchRerankInputFingerprint(queryHandle:string,queryText:string,candidates:readonly {handle:string;inputSha256:string}[]){
  return digest(["sol-rerank-text-input-v1",queryHandle,queryText,candidates.map(({handle,inputSha256})=>[handle,inputSha256])]);
}
export function researchCorpusFingerprint(scope:{workspaceId:string;libraryId:string},cases:InspirationCaseCard[]){
  const versions=cases.map(c=>[c.caseId,c.revision] as const).sort((a,b)=>a[0].localeCompare(b[0]));
  return createHash("sha256").update(JSON.stringify([scope.workspaceId,scope.libraryId,versions])).digest("hex");
}
export function researchEmbeddingCaseInput(card:InspirationCaseCard) {
  return {revision:card.revision,inputSha256:createHash("sha256").update(caseEmbeddingText(card)).digest("hex")};
}
export async function withRetainedResearchVectors(args:RetrievalExperiment,libraryId:string,cases:InspirationCaseCard[],
  profile=embeddingCacheProfile(),read=readRetainedVectors){
  if(cases.some(c=>c.libraryId!==libraryId||!c.analysisAllowed)||!unique(cases.map(c=>c.caseId)))throw new Error("INVALID_CORPUS_SCOPE");
  const corpus=researchCorpusFingerprint({workspaceId:args.workspaceId,libraryId},cases);
  if(args.corpusSha256 && args.corpusSha256!==corpus)throw new Error("CORPUS_CHANGED");
  if(args.embeddings)return {experiment:args,source:"provided_receipt" as const};
  if(!profile)return {experiment:args,source:"profile_not_configured" as const};
  if(!args.corpusSha256 || cases.length<200 || cases.length>500 || !args.queries.length)
    return {experiment:args,source:"awaiting_frozen_study" as const};
  const queries=await read(args.workspaceId,libraryId,profile,new Map(args.queries.map(q=>[q.id,q.query])));
  const items=await read(args.workspaceId,libraryId,profile,new Map(cases.map(c=>[c.caseId,caseEmbeddingText(c)])));
  const vectors=(items:Map<string,CachedEmbedding>)=>Object.fromEntries([...items].map(([id,value])=>[id,value.vector]));
  const caseInputs=Object.fromEntries(cases.filter(c=>items.has(c.caseId)).map(c=>[c.caseId,researchEmbeddingCaseInput(c)]));
  const embeddings={providerRunId:"retained-cache",space:embeddingSpace(profile),dimensions:profile.dimensions,corpusSha256:corpus,caseInputs,
    queries:vectors(queries),cases:vectors(items),queryHandles:Object.fromEntries(args.queries.map(q=>[q.id,researchQueryHandle(args,corpus,q)]))};
  return {experiment:{...args,embeddings},source:"retained_cache" as const};
}
// Case judgments are binary. Full MRR uses the entire ranking returned by the method; NDCG is cut at ten.
export function judgeResearchRanking(ranking:string[],relevant:Set<string>){
  const hits=(limit:number)=>ranking.slice(0,limit).filter(id=>relevant.has(id)).length;
  const hitsAt5=hits(5), first=ranking.findIndex(id=>relevant.has(id));
  const discount=(index:number)=>1/Math.log2(index+2);
  const dcg=ranking.slice(0,10).reduce((total,id,i)=>total+(relevant.has(id)?discount(i):0),0);
  const ideal=Array.from({length:Math.min(10,relevant.size)},(_,i)=>discount(i)).reduce((a,b)=>a+b,0);
  return {hitAt5:Number(hitsAt5>0),recallAt5:hitsAt5/relevant.size,recallAt10:hits(10)/relevant.size,
    mrrAt5:first>=0 && first<5?1/(first+1):0,mrr:first<0?0:1/(first+1),ndcgAt10:dcg/ideal};
}
// Case relevance cannot establish relevance of an individual photo. Only explicitly returned, labeled images count.
type ImageJudgments=Map<string,Map<string,boolean>>;
function scoreShownImages(ranking:string[],matched:ReadonlyMap<string,string>|undefined,labels:ImageJudgments,queryHandle:string){
  if(!labels.size)return null;
  const positions=ranking.slice(0,5).map((caseId,index)=>{
    const imageId=matched?.get(caseId);
    const label=imageId===undefined?undefined:labels.get(caseId)?.get(imageId);
    return {rank:index+1,imageHandle:imageId===undefined?null:digest([queryHandle,caseId,imageId]),
      judgment:label===undefined?"unknown" as const:label?"relevant" as const:"irrelevant" as const};
  });
  const relevant=positions.filter(p=>p.judgment==="relevant").length;
  const irrelevant=positions.filter(p=>p.judgment==="irrelevant").length;
  const unknown=positions.length-relevant-irrelevant;
  const hasPositiveLabel=[...labels.values()].some(images=>[...images.values()].includes(true));
  const hitKnown=hasPositiveLabel && (relevant>0 || unknown===0);
  return {positions,relevant,irrelevant,unknown,hitAt5:hitKnown?Number(relevant>0):null};
}
function unique(ids:string[]){return new Set(ids).size===ids.length;}
function rounded(value:number){return Math.round(value*10_000)/10_000;}
export function evaluateResearchLibrary(args:RetrievalExperiment,libraryId:string,cases:InspirationCaseCard[],measurements:Measurements,
  prepare?:(row:PrivateRerankShortlist)=>void,textCandidateIds?:TextCandidateIds) {
  if(cases.some(c=>!c.analysisAllowed||c.libraryId!==libraryId)||!unique(cases.map(c=>c.caseId)))throw new Error("INVALID_CORPUS_SCOPE");
  const corpusSha256=researchCorpusFingerprint({workspaceId:args.workspaceId,libraryId},cases);
  const inventory={corpusSha256,cases:cases.length,images:cases.reduce((n,c)=>n+c.images.length,0),
    observedImages:cases.reduce((n,c)=>n+c.images.filter(i=>c.claims.some(v=>v.kind==="visual_observation"&&v.imageIds.includes(i.imageId))).length,0),
    casesWithPixelMeasurements:cases.filter(c=>measurements.get(c.caseId)?.size).length};
  if(args.corpusSha256 && args.corpusSha256!==corpusSha256)throw new Error("CORPUS_CHANGED");
  if(cases.length<200 || cases.length>500)return {status:"insufficient_authorized_cases",inventory};
  if(!args.queries.length)return {status:"awaiting_relevance_judgments",inventory};
  if(!args.corpusSha256 || !unique(args.queries.map(q=>q.id)))throw new Error("JUDGMENTS_MUST_IDENTIFY_ONE_FROZEN_CORPUS");
  return {...compareLabeledQueries(args,cases,measurements,prepare,textCandidateIds),inventory};
}
// Same scoring function for the large gated run and small offline regressions.
export function compareLabeledQueries(args:RetrievalExperiment,cases:InspirationCaseCard[],measurements:Measurements,
  prepare?:(row:PrivateRerankShortlist)=>void,textCandidateIds?:TextCandidateIds){
  const corpusBinding=args.corpusSha256??researchCorpusFingerprint({workspaceId:args.workspaceId,libraryId:cases[0]?.libraryId??""},cases);
  const judgmentsSha256=researchJudgmentsFingerprint(args,corpusBinding);
  if(args.judgmentsSha256 && args.judgmentsSha256!==judgmentsSha256)throw new Error("JUDGMENTS_CHANGED");
  const caseInputs=new Map(cases.map(c=>[c.caseId,researchEmbeddingCaseInput(c)]));
  const receipt=args.embeddings;
  const vectorData=args.corpusSha256 && receipt?.corpusSha256!==corpusBinding ? undefined : receipt;
  const vectors=new Map<string,CachedEmbedding>();
  if(vectorData)for(const c of cases){
    const vector=vectorData.cases[c.caseId];
    if(!validVector(vector,vectorData.dimensions))continue;
    if(args.corpusSha256){
      const input=vectorData.caseInputs?.[c.caseId];
      if(input?.revision!==c.revision || input.inputSha256!==caseInputs.get(c.caseId)!.inputSha256)continue;
    }
    vectors.set(c.caseId,{space:vectorData.space,dimensions:vectorData.dimensions,vector});
  }
  const pixels=new Map(cases.map(card=>[card.caseId,new Map(sourceBackedImages(card).flatMap(({imageId})=>{
    const measurement=measurements.get(card.caseId)?.get(imageId);
    return measurement?[[imageId,measurement] as const]:[];
  }))]));
  const rerankCoverage={recordedScores:0,emptyShortlist:0,missingReceipt:0,missingShortlist:0};
  const authorizedImages=new Map(cases.map(c=>[c.caseId,new Set(sourceBackedImages(c).map(i=>i.imageId))]));
  const runs=args.queries.map(q=>{
    const relevant=new Set(q.relevant);
    if(!relevant.size || [...relevant].some(id=>!caseInputs.has(id)||id===q.image?.caseId) ||
      (q.image && !authorizedImages.get(q.image.caseId)?.has(q.image.imageId)))
      throw new Error("JUDGMENT_OUTSIDE_CORPUS");
    const candidates=cases.filter(c=>c.caseId!==q.image?.caseId);
    const labels:ImageJudgments=new Map();
    for(const label of q.imageJudgments??[]){
      if(label.caseId===q.image?.caseId || !authorizedImages.get(label.caseId)?.has(label.imageId))throw new Error("JUDGMENT_OUTSIDE_CORPUS");
      const images=labels.get(label.caseId)??new Map<string,boolean>();
      if(images.has(label.imageId))throw new Error("DUPLICATE_IMAGE_JUDGMENT");
      images.set(label.imageId,label.relevant);
      labels.set(label.caseId,images);
    }
    const seed=appearanceSeed(q);
    const catalogIds=seed?undefined:textCandidateIds?.get(q.id);
    if(!seed && textCandidateIds && !catalogIds)throw new Error("MISSING_TEXT_CATALOG_CANDIDATES");
    const designCandidates=catalogIds?candidates.filter(c=>catalogIds.has(c.caseId)):candidates;
    const designQuery=referenceSearchTerms(q.query.trim()).join(" ");
    const queryHandle=researchQueryHandle(args,corpusBinding,q);
    const boundVector=!args.corpusSha256||vectorData?.queryHandles?.[q.id]===queryHandle;
    const qVector=vectorData?.queries[q.id], queryEmbedding=boundVector&&vectorData&&validVector(qVector,vectorData.dimensions)?
      {space:vectorData.space,dimensions:vectorData.dimensions,vector:qVector}:null;
    const pixelQuery=seed?measurements.get(seed.caseId)?.get(seed.imageId):undefined;
    const requiredEvidence=requiredAppearanceEvidence(q,candidates);
    const vectorReady=!!queryEmbedding && candidates.every(c=>vectors.has(c.caseId));
    const pixelsReady=!seed || (!!pixelQuery && candidates.every(c=>pixels.get(c.caseId)!.size>0)
      && (requiredEvidence??[]).every(({card,imageId})=>pixels.get(card.caseId)?.has(imageId)));
    let shortlist:string[]=[];
    const matchedImages=new Map<string,string>();
    function timed(method:Method,run:()=>string[],unavailable?:string){
      if(unavailable)return {method,unavailable};
      const start=performance.now(), ranking=run(), ms=performance.now()-start;
      if(method==="imageText")shortlist=ranking.slice(0,20);
      const shown=method==="imageText"||method==="rerank"?matchedImages:undefined;
      return {method,...judgeResearchRanking(ranking,relevant),imageTop5:scoreShownImages(ranking,shown,labels,queryHandle),localRankMs:rounded(ms)};
    }
    const measures:Array<ReturnType<typeof timed> & {basis?:"recorded_scores"|"empty_shortlist"}>=[
      timed("keyword",()=>candidates.map(c=>({id:c.caseId,s:catalogKeywordScore(c,q.query)})).filter(row=>row.s>0)
        .sort((a,b)=>b.s-a.s||a.id.localeCompare(b.id)).map(row=>row.id)),
      timed("vector",()=>rankEmbeddings(queryEmbedding!,candidates.map(c=>({caseId:c.caseId,allowed:true,embedding:vectors.get(c.caseId)}))).filter(x=>x.score>0).map(x=>x.caseId),
        vectorReady?undefined:"missing_approved_vectors"),
      timed("imageText",()=> {
        const ranked=pixelQuery
        ? rankVisualMatches(candidates,designQuery,pixelQuery,pixels,20,requiredEvidence)
        : rankTextDesignCases(designCandidates,q.query,designQuery,20,undefined,q.requiredPhotoDetails);
        for(const row of ranked)if(row.matchedImageId)matchedImages.set(row.caseId,row.matchedImageId);
        return ranked.map(row=>row.caseId);
      },
        pixelsReady?undefined:"missing_measured_images"),
    ];
    const rerankCandidates=shortlist.map(id=>({handle:digest([queryHandle,id]),inputSha256:caseInputs.get(id)!.inputSha256}));
    const handles=rerankCandidates.map(candidate=>candidate.handle);
    const inputSha256=researchRerankInputFingerprint(queryHandle,q.query,rerankCandidates);
    prepare?.({queryHandle,input:handles,inputSha256});
    const useHandles=args.reranker?.format==="scoped-handles-v1";
    const expected=useHandles?handles:shortlist;
    const rerank=args.reranker?.queries[useHandles?queryHandle:q.id], complete=!!rerank && shortlist.length>0 &&
      (useHandles||!args.corpusSha256||rerank.queryHandle===queryHandle) &&
      (rerank.inputSha256===inputSha256||(!args.corpusSha256 && rerank.inputSha256===undefined)) &&
      JSON.stringify(rerank.input)===JSON.stringify(expected) && Object.keys(rerank.scores).length===shortlist.length &&
      expected.every(id=>Number.isFinite(rerank.scores[id]));
    if(!pixelsReady){
      rerankCoverage.missingShortlist++;
      measures.push({method:"rerank",unavailable:"missing_image_text_shortlist"});
    }else if(!shortlist.length){
      // Retrieval ran: even a perfect reranker cannot recover a relevant item from an empty input.
      rerankCoverage.emptyShortlist++;
      measures.push({method:"rerank",basis:"empty_shortlist",...judgeResearchRanking([],relevant),imageTop5:scoreShownImages([],matchedImages,labels,queryHandle),localRankMs:0});
    }else if(!complete){
      rerankCoverage.missingReceipt++;
      measures.push({method:"rerank",unavailable:"missing_reranker_receipt_for_this_shortlist"});
    }else{
      rerankCoverage.recordedScores++;
      measures.push({...timed("rerank",()=>shortlist.map((caseId,index)=>({caseId,score:rerank.scores[expected[index]!]!}))
        .sort((a,b)=>b.score-a.score).map(row=>row.caseId)),basis:"recorded_scores"});
    }
    return {queryId:q.id,measures};
  });
  const common=runs.filter(r=>r.measures.every(s=>s.unavailable===undefined));
  function summary(selected:typeof runs,method:Method){
    const results=selected.flatMap(r=>r.measures.flatMap(m=>m.method===method&&m.unavailable===undefined?[m]:[]));
    const imageScores=results.flatMap(m=>m.imageTop5?[m.imageTop5]:[]);
    const imageHits=imageScores.flatMap(s=>s.hitAt5===null?[]:[s.hitAt5]);
    const relevant=imageScores.reduce((n,s)=>n+s.relevant,0), irrelevant=imageScores.reduce((n,s)=>n+s.irrelevant,0);
    const judged=relevant+irrelevant;
    const imageTop5=imageScores.length?{labeledQueries:imageScores.length,knownHitQueries:imageHits.length,
      hitRate:imageHits.length?rounded(imageHits.reduce((a,b)=>a+b,0)/imageHits.length):null,
      relevant,irrelevant,unknown:imageScores.reduce((n,s)=>n+s.unknown,0),
      irrelevantRateAmongJudged:judged?rounded(irrelevant/judged):null}:null;
    const avg=(field:"hitAt5"|"recallAt5"|"recallAt10"|"mrrAt5"|"mrr"|"ndcgAt10"|"localRankMs")=>results.length?
      rounded(results.reduce((n,m)=>n+(m[field]??0),0)/results.length):null;
    return {method,judged:results.length,total:selected.length,hitAt5:avg("hitAt5"),recallAt5:avg("recallAt5"),mrrAt5:avg("mrrAt5"),
      recallAt10:avg("recallAt10"),mrr:avg("mrr"),ndcgAt10:avg("ndcgAt10"),imageTop5,localRankMeanMs:avg("localRankMs")};
  }
  const status=!runs.length?"awaiting_relevance_judgments":common.length!==runs.length?"partial_method_coverage":
    rerankCoverage.emptyShortlist?"four_methods_scored":"four_methods_replayed";
  const perMethod=methodNames.map(m=>summary(runs,m));
  function receiptUsage(receipt:NonNullable<RetrievalExperiment["embeddings"]>["usage"]){
    return receipt?{latencyMs:receipt.latencyMs??null,totalCost:receipt.totalCost??null,currency:receipt.currency??null}:null;
  }
  return {status,judgmentsSha256,judgedQueries:runs.length,rerankCoverage,
    comparableQueries:common.length,perMethod,onIdenticalQueries:methodNames.map(m=>summary(common,m)),
    providerReceipts:{
      embeddings:perMethod.some(m=>m.method==="vector" && m.judged>0)?receiptUsage(vectorData?.usage):null,
      reranker:rerankCoverage.recordedScores?receiptUsage(args.reranker?.usage):null,
    },runs};
}
