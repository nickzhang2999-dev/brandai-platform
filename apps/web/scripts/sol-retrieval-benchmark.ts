import { readFile,realpath,writeFile } from "node:fs/promises";
import { dirname,join } from "node:path";
import { parseArgs } from "node:util";
import { prisma } from "@brandai/db";
import { SolImageMeasurements,type InspirationCaseCard } from "@brandai/contracts";
import { ApiException } from "../src/lib/api-exception";
import { requireActiveEditor } from "../src/lib/inspiration/access";
import { readInspirationImage } from "../src/lib/inspiration/image-store";
import { resolveLibrary } from "../src/lib/inspiration/library";
import { Manifest,PublishedCase,sha256 } from "../src/lib/inspiration/protocol";
import { activeRecords } from "../src/lib/inspiration/replica";
import { assertSnapshotReadScope,isSnapshotRelease,snapshotCatalogPage } from "../src/lib/inspiration/snapshot-catalog";
import { currentCases,getCase,requireEnabled } from "../src/lib/inspiration/service";
import { hashStudioPayload } from "../src/lib/studio-generation-policy";
import { measureDesignImage,measurementKey } from "../src/lib/inspiration/sol-image-measurements";
import { readSnapshotImageMeasurements } from "../src/lib/inspiration/snapshot-image-measurements";
import { appearanceSeed,requiredAppearanceEvidence,evaluateResearchLibrary,researchCorpusFingerprint,RetrievalExperiment,withRetainedResearchVectors,type PrivateRerankShortlist } from "../src/lib/inspiration/sol-retrieval-evaluation";
import { legacyMeasurementCandidates,referenceSearchTerms,sourceBackedImages } from "../src/lib/inspiration/sol-retrieval";

import { runMultimodalStudy } from "./sol-multimodal-study";

async function measureFrozenCase(workspaceId:string,libraryId:string,releaseId:string,
  card:InspirationCaseCard,imageIds:string[],legacyImageHashes:(releaseId:string)=>Promise<ReadonlyMap<string,string>>) {
  const photos=await readFrozenPhotos(workspaceId,libraryId,releaseId,card,imageIds,legacyImageHashes);
  const measured=new Map<string,SolImageMeasurements>();
  for(const [imageId,bytes] of photos){
    const pixels=await measureDesignImage(bytes);
    if(pixels)measured.set(imageId,pixels);
  }
  return measured;
}

async function readFrozenPhotos(workspaceId:string,libraryId:string,releaseId:string,card:InspirationCaseCard,
  imageIds:string[],legacyImageHashes:(releaseId:string)=>Promise<ReadonlyMap<string,string>>,forProvider=false) {
  const current=await getCase(workspaceId,card.caseId,card.revision,libraryId).catch((error:unknown)=>{
    if(error instanceof ApiException && error.status===404)throw new Error("CORPUS_CHANGED");
    throw error;
  });
  if(!current.case.analysisAllowed || current.activeRelease!==releaseId)throw new Error("CORPUS_CHANGED");
  const record=PublishedCase.parse(current.row.body);
  const bound=new Map(record.images.map(image=>[image.image_id,image]));
  if(forProvider){
    const editorial=record.editorial as { rights_evidence?: { license?:string; license_url?:string } } | undefined;
    const rights=editorial?.rights_evidence;
    if(!rights || rights.license!=="CC0-1.0" || rights.license_url!=="https://creativecommons.org/publicdomain/zero/1.0/" ||
      imageIds.some(id=>!record.sources.some(source=>source.source_id===bound.get(id)?.source_id && source.license==="CC0-1.0")))
      throw new Error("OMNI_MULTIMODAL_SOURCE_RIGHTS_REQUIRED");
  }
  const sourced=new Set(sourceBackedImages(current.case).map(image=>image.imageId));
  const snapshot=current.snapshotVersion===3;
  const legacy=snapshot?null:await legacyImageHashes(current.row.releaseId);
  const photos=new Map<string,Buffer>();
  for(const imageId of imageIds){
    const path=bound.get(imageId)?.path;
    if(!path || !sourced.has(imageId))throw new Error("CORPUS_CHANGED");
    // Snapshot paths are content-addressed in the signed case. Legacy paths use the signed file list.
    const expected=legacy?.get(path)??(snapshot?path.match(/^images\/([a-f0-9]{64})\.(?:png|jpe?g|webp)$/)?.[1]:undefined);
    if(!expected)continue;
    const stored=await readInspirationImage(current.row,path,releaseId,snapshot);
    if(stored?.sha256!==expected)continue;
    const bytes=Buffer.from(stored.bytes.buffer,stored.bytes.byteOffset,stored.bytes.byteLength);
    if(sha256(bytes)!==expected)continue;
    photos.set(imageId,bytes);
  }
  return photos;
}

async function run(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    "measure-pixels":{type:"boolean"},"prepare-rerank":{type:"string"},"multimodal-journal":{type:"string"},"multimodal-canary":{type:"string"},"verify-multimodal-inputs":{type:"boolean"},
  }});
  const [path]=positionals, outputName=values["prepare-rerank"];
  if(!path)throw new Error("MISSING_LOCAL_EXPERIMENT_FILE");
  const multimodalJournal=values["multimodal-journal"]??values["multimodal-canary"];
  const canary=values["multimodal-canary"]!==undefined;
  const multimodalModes=[values["multimodal-journal"]!==undefined,canary,values["verify-multimodal-inputs"]===true];
  if(multimodalModes.filter(Boolean).length>1)throw new Error("CHOOSE_ONE_MULTIMODAL_STUDY_MODE");
  if(positionals.length!==1 || (outputName!==undefined&&!/^[a-z0-9_-]+\.private\.json$/i.test(outputName)) ||
    (multimodalJournal!==undefined&&!/^[a-z0-9_-]+\.private\.jsonl$/i.test(multimodalJournal)))
    throw new Error("INVALID_PRIVATE_PREPARATION_FILE");
  const remotePath=/^(?:[/\\]{2}|[a-z]+:\/\/)/i;
  if(remotePath.test(path))throw new Error("LOCAL_STUDY_DIRECTORY_REQUIRED");
  const studyPath=await realpath(path);
  if(remotePath.test(studyPath))throw new Error("LOCAL_STUDY_DIRECTORY_REQUIRED");
  const args=RetrievalExperiment.parse(JSON.parse(await readFile(studyPath,"utf8")));
  const {workspaceId,userId,projectId}=args;
  async function checkProject(){
    requireEnabled();
    await requireActiveEditor(workspaceId,userId);
    if(!await prisma.project.findFirst({where:{id:projectId,workspaceId,archivedAt:null},select:{id:true}}))throw new Error("PROJECT_UNAVAILABLE");
  }
  await checkProject();
  const library=await resolveLibrary(workspaceId,args.libraryId), {release,state}=await activeRecords(library,{skipSnapshotRecords:true});
  let selected:string[]|undefined;
  if(isSnapshotRelease(release)){
    assertSnapshotReadScope(release!,library);
    selected=[];
    let cursor:string|null=null;
    do {
      const page=await snapshotCatalogPage(library.id,release!.releaseId,{}, {limit:Math.min(200,500-selected.length),cursor}, {analysisOnly:true});
      selected.push(...page.records.map(r=>r.caseId));
      cursor=page.nextCursor;
    }while(cursor && selected.length<500);
  }
  const cases=release?(await currentCases(workspaceId,library.id,selected)).cases.filter(c=>c.analysisAllowed).sort((a,b)=>a.caseId.localeCompare(b.caseId)).slice(0,500):[];
  const fingerprint=researchCorpusFingerprint({workspaceId,libraryId:library.id},cases);
  if(args.corpusSha256 && args.corpusSha256!==fingerprint)throw new Error("CORPUS_CHANGED");
  if(args.queries.length && cases.length>=200 &&
    (!args.corpusSha256 || new Set(args.queries.map(query=>query.id)).size!==args.queries.length))
    throw new Error("JUDGMENTS_MUST_IDENTIFY_ONE_FROZEN_CORPUS");

  const textCandidateIds=new Map<string,Set<string>>();
  if(cases.length>=200){
    const versions=new Map(cases.map(card=>[card.caseId,card.revision]));
    for(const query of args.queries.filter(query=>!appearanceSeed(query))){
      // Use the same catalog page as a Studio lookup, restricted to the frozen cohort.
      const expanded=referenceSearchTerms(query.query.trim()).join(" ");
      const current=await currentCases(workspaceId,library.id,undefined,{query:expanded});
      if(!current.hasActiveRelease)throw new Error("CORPUS_CHANGED");
      const ids=new Set<string>();
      for(const card of current.cases){
        const revision=versions.get(card.caseId);
        if(revision===undefined)continue;
        if(card.libraryId!==library.id || !card.analysisAllowed || card.revision!==revision)throw new Error("CORPUS_CHANGED");
        ids.add(card.caseId);
      }
      textCandidateIds.set(query.id,ids);
    }
  }

  const hasImageQuery=args.queries.some(query=>appearanceSeed(query));
  const preparePixels=!!(values["measure-pixels"] && hasImageQuery && release && args.corpusSha256 && cases.length>=200);
  if(preparePixels){
    const byCase=new Map(cases.map(card=>[card.caseId,card]));
    for(const {image,relevant} of args.queries){
      const anchorCase=image&&byCase.get(image.caseId);
      if(relevant.some(id=>!byCase.has(id)||id===image?.caseId) ||
        (image&&(!anchorCase||!sourceBackedImages(anchorCase).some(candidate=>candidate.imageId===image.imageId))))
        throw new Error("JUDGMENT_OUTSIDE_CORPUS");
    }
  }
  const detailImages=new Map<string,Set<string>>();
  for(const query of args.queries){
    if(!query.requiredPhotoDetails || !appearanceSeed(query))continue;
    const candidates=cases.filter(card=>card.caseId!==query.image?.caseId);
    for(const {card,imageId} of requiredAppearanceEvidence(query,candidates)??[]){
      const ids=detailImages.get(card.caseId)??new Set<string>();
      ids.add(imageId);
      detailImages.set(card.caseId,ids);
    }
  }
  const imageIdsByCase=new Map(cases.map(card=>{
    const anchors=args.queries.flatMap(q=>{
      const seed=appearanceSeed(q);
      return seed?.caseId===card.caseId?[seed.imageId]:[];
    });
    const candidates=sourceBackedImages(card).map(image=>image.imageId);
    return [card.caseId,{candidates,anchors}] as const;
  }));
  const measured=await readSnapshotImageMeasurements(library.id,cases.map(card=>({caseId:card.caseId,revision:card.revision})));
  // Reuse library measurements first, followed by retained workspace measurements.
  for(let i=0;i<cases.length;i+=50){
    const keys=new Map<string,{caseId:string;imageId:string}>();
    for(const c of cases.slice(i,i+50)){
      const version=hashStudioPayload([library.id,c.caseId,c.revision]);
      const {anchors}=imageIdsByCase.get(c.caseId)!;
      const legacyIds=legacyMeasurementCandidates(c).map(image=>image.imageId);
      for(const imageId of new Set([...legacyIds,...anchors,...(detailImages.get(c.caseId)??[])])){
        if(!measured.get(c.caseId)?.has(imageId))
          keys.set(measurementKey(library.id,c.caseId,version,imageId),{caseId:c.caseId,imageId});
      }
    }
    if(!keys.size)continue;
    const cache=await prisma.inspirationEmbedding.findMany({where:{workspaceId,key:{in:[...keys.keys()]}},select:{key:true,payloadJson:true}});
    for(const row of cache){
      const id=keys.get(row.key), value=SolImageMeasurements.safeParse(row.payloadJson);
      if(!id||!value.success)continue;
      const group=measured.get(id.caseId)??new Map<string,SolImageMeasurements>();group.set(id.imageId,value.data);measured.set(id.caseId,group);
    }
  }
  const legacyManifests=new Map<string,Promise<ReadonlyMap<string,string>>>();
  function legacyImageHashes(releaseId:string){
    const existing=legacyManifests.get(releaseId);
    if(existing)return existing;
    const files=prisma.inspirationRelease.findUnique({where:{libraryId_releaseId:{libraryId:library.id,releaseId}},
      select:{manifest:true}}).then(row=>new Map(Manifest.parse(row?.manifest).files.map(file=>[file.path,file.sha256])));
    legacyManifests.set(releaseId,files);
    return files;
  }
  const pixelPreparation={attempted:0,measuredInMemory:0,unavailable:0};
  if(preparePixels && release){
    const missing=cases.map(card=>{
      const {candidates,anchors}=imageIdsByCase.get(card.caseId)!, known=measured.get(card.caseId);
      // Cover the general appearance, the query anchor, and any candidate photo needed as evidence.
      const fallback=candidates.some(id=>known?.has(id))?[]:candidates.slice(0,1);
      const images=[...new Set([...anchors,...fallback,...(detailImages.get(card.caseId)??[])])].filter(id=>!known?.has(id));
      return {card,images};
    }).filter(entry=>entry.images.length);
    for(let i=0;i<missing.length;i+=2){
      await checkProject();
      const batch=missing.slice(i,i+2);
      const results=await Promise.all(batch.map(({card,images})=>measureFrozenCase(workspaceId,library.id,release.releaseId,card,images,legacyImageHashes)));
      for(const [index,measurements] of results.entries()){
        const {card,images}=batch[index]!;
        pixelPreparation.attempted+=images.length;
        pixelPreparation.measuredInMemory+=measurements.size;
        pixelPreparation.unavailable+=images.length-measurements.size;
        const known=measured.get(card.caseId)??new Map<string,SolImageMeasurements>();
        for(const [id,value] of measurements)known.set(id,value);
        if(known.size)measured.set(card.caseId,known);
      }
    }
  }
  const {experiment,source}=await withRetainedResearchVectors(args,library.id,cases);
  const shortlists:PrivateRerankShortlist[]=[];
  const result=evaluateResearchLibrary(experiment,library.id,cases,measured,outputName?row=>shortlists.push(row):undefined,textCandidateIds);
  async function checkLibraryScope(){
    await checkProject();
    const currentLibrary=await resolveLibrary(workspaceId,args.libraryId);
    if(currentLibrary.id!==library.id||currentLibrary.ownerId!==library.ownerId)throw new Error("LIBRARY_CHANGED");
    const fresh=cases.length?(await currentCases(workspaceId,library.id,cases.map(c=>c.caseId))).cases.filter(c=>c.analysisAllowed):[];
    if(researchCorpusFingerprint({workspaceId,libraryId:library.id},fresh)!==fingerprint)throw new Error("CORPUS_CHANGED");
    const currentState=await prisma.inspirationState.findUnique({where:{libraryId:library.id},
      select:{activeRelease:true,releaseSequence:true,withdrawalSequence:true,withdrawalHash:true}});
    if(state?.activeRelease!==currentState?.activeRelease||state?.releaseSequence!==currentState?.releaseSequence||
      state?.withdrawalSequence!==currentState?.withdrawalSequence||state?.withdrawalHash!==currentState?.withdrawalHash)throw new Error("CORPUS_CHANGED");
  }
  await checkLibraryScope();
  const runMultimodal=multimodalJournal!==undefined || values["verify-multimodal-inputs"];
  if(runMultimodal && (!release || !("judgmentsSha256" in result)))throw new Error("OMNI_MULTIMODAL_FROZEN_SCOPE_REQUIRED");
  const multimodal=runMultimodal && release ? await runMultimodalStudy({
    args, corpus:fingerprint, cases, canary, outputPath:multimodalJournal===undefined?undefined:join(dirname(studyPath),multimodalJournal),
    async checkScope(){
      await checkProject();
      const latest=await prisma.inspirationState.findUnique({where:{libraryId:library.id},
        select:{activeRelease:true,releaseSequence:true,withdrawalSequence:true,withdrawalHash:true}});
      if(state?.activeRelease!==latest?.activeRelease || state?.releaseSequence!==latest?.releaseSequence ||
        state?.withdrawalSequence!==latest?.withdrawalSequence || state?.withdrawalHash!==latest?.withdrawalHash)
        throw new Error("CORPUS_CHANGED");
    },
    async readSignedPhoto(card,imageId){
      const photos=await readFrozenPhotos(workspaceId,library.id,release.releaseId,card,[imageId],legacyImageHashes,true);
      const bytes=photos.get(imageId);
      if(!bytes)throw new Error("OMNI_MULTIMODAL_SIGNED_PHOTO_UNAVAILABLE");
      return bytes;
    },
  }) : undefined;
  if(multimodal)await checkLibraryScope();
  if(outputName&&shortlists.length&&"judgmentsSha256" in result)await writeFile(join(dirname(studyPath),outputName),
    JSON.stringify({format:"scoped-handles-v1",judgmentsSha256:result.judgmentsSha256,rows:shortlists}),{flag:"wx",mode:0o600});
  const runs="runs" in result?result.runs.map((r,i)=>({queryNumber:i+1,measures:r.measures})):undefined;
  console.log(JSON.stringify({...result,runs,multimodal,preparedQueries:shortlists.filter(row=>row.input.length>0).length,
    textQueriesFromCatalog:textCandidateIds.size,
    ...(values["measure-pixels"]?{pixelPreparation}:{}),
    retainedVectors:{source,caseHits:source==="retained_cache"?Object.keys(experiment.embeddings!.cases).length:null,
      queryHits:source==="retained_cache"?Object.keys(experiment.embeddings!.queries).length:null}},null,2));
}
run().catch((e:unknown)=>{
  // No secrets, query bodies, asset titles or model outputs in terminal logs.
  const message=e instanceof Error&&/^[A-Z_]+$/.test(e.message)?e.message:"SCOPE_OR_INPUT_UNAVAILABLE";
  process.stderr.write(message+"\n");process.exitCode=1;
}).finally(()=>prisma.$disconnect());
