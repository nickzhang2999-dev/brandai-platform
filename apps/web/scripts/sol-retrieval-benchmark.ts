import { readFile,realpath,writeFile } from "node:fs/promises";
import { dirname,join } from "node:path";
import { prisma } from "@brandai/db";
import { SolImageMeasurements } from "@brandai/contracts";
import { requireActiveEditor } from "../src/lib/inspiration/access";
import { resolveLibrary } from "../src/lib/inspiration/library";
import { activeRecords } from "../src/lib/inspiration/replica";
import { assertSnapshotReadScope,isSnapshotRelease,snapshotCatalogPage } from "../src/lib/inspiration/snapshot-catalog";
import { currentCases,requireEnabled } from "../src/lib/inspiration/service";
import { hashStudioPayload } from "../src/lib/studio-generation-policy";
import { measurementKey } from "../src/lib/inspiration/sol-image-measurements";
import { evaluateResearchLibrary,researchCorpusFingerprint,RetrievalExperiment,withRetainedResearchVectors,type PrivateRerankShortlist } from "../src/lib/inspiration/sol-retrieval-evaluation";

async function run(){
  const [path,option,outputName,...extra]=process.argv.slice(2);
  if(!path)throw new Error("MISSING_LOCAL_EXPERIMENT_FILE");
  if(option!==undefined&&(option!=="--prepare-rerank"||!outputName||!/^[a-z0-9_-]+\.private\.json$/i.test(outputName)||extra.length))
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
  const measured=new Map<string,Map<string,SolImageMeasurements>>();
  // Read retained features only; running an evaluation must not fill a cache or trigger a model request.
  for(let i=0;i<cases.length;i+=50){
    const keys=new Map<string,{caseId:string;imageId:string}>();
    for(const c of cases.slice(i,i+50)){
      const version=hashStudioPayload([library.id,c.caseId,c.revision]);
      const anchors=args.queries.flatMap(q=>q.image?.caseId===c.caseId?[q.image.imageId]:[]);
      for(const imageId of new Set([...c.images.slice(0,2).map(img=>img.imageId),...anchors]))
        keys.set(measurementKey(library.id,c.caseId,version,imageId),{caseId:c.caseId,imageId});
    }
    const cache=await prisma.inspirationEmbedding.findMany({where:{workspaceId,key:{in:[...keys.keys()]}},select:{key:true,payloadJson:true}});
    for(const row of cache){
      const id=keys.get(row.key), value=SolImageMeasurements.safeParse(row.payloadJson);
      if(!id||!value.success)continue;
      const group=measured.get(id.caseId)??new Map<string,SolImageMeasurements>();group.set(id.imageId,value.data);measured.set(id.caseId,group);
    }
  }
  const {experiment,source}=await withRetainedResearchVectors(args,library.id,cases);
  const shortlists:PrivateRerankShortlist[]=[];
  const result=evaluateResearchLibrary(experiment,library.id,cases,measured,option?row=>shortlists.push(row):undefined);
  await checkProject();
  const currentLibrary=await resolveLibrary(workspaceId,args.libraryId);
  if(currentLibrary.id!==library.id||currentLibrary.ownerId!==library.ownerId)throw new Error("LIBRARY_CHANGED");
  const fresh=cases.length?(await currentCases(workspaceId,library.id,cases.map(c=>c.caseId))).cases.filter(c=>c.analysisAllowed):[];
  if(researchCorpusFingerprint({workspaceId,libraryId:library.id},fresh)!==result.inventory.corpusSha256)throw new Error("CORPUS_CHANGED");
  const currentState=await prisma.inspirationState.findUnique({where:{libraryId:library.id},
    select:{activeRelease:true,releaseSequence:true,withdrawalSequence:true,withdrawalHash:true}});
  if(state?.activeRelease!==currentState?.activeRelease||state?.releaseSequence!==currentState?.releaseSequence||
    state?.withdrawalSequence!==currentState?.withdrawalSequence||state?.withdrawalHash!==currentState?.withdrawalHash)throw new Error("CORPUS_CHANGED");
  if(outputName&&shortlists.length)await writeFile(join(dirname(studyPath),outputName),
    JSON.stringify({format:"scoped-handles-v1",rows:shortlists}),{flag:"wx",mode:0o600});
  const runs="runs" in result?result.runs.map((r,i)=>({queryNumber:i+1,measures:r.measures})):undefined;
  console.log(JSON.stringify({...result,runs,preparedQueries:shortlists.filter(row=>row.input.length>0).length,
    retainedVectors:{source,caseHits:source==="retained_cache"?Object.keys(experiment.embeddings!.cases).length:null,
      queryHits:source==="retained_cache"?Object.keys(experiment.embeddings!.queries).length:null}},null,2));
}
run().catch((e:unknown)=>{
  // No secrets, query bodies, asset titles or model outputs in terminal logs.
  const message=e instanceof Error&&/^[A-Z_]+$/.test(e.message)?e.message:"SCOPE_OR_INPUT_UNAVAILABLE";
  process.stderr.write(message+"\n");process.exitCode=1;
}).finally(()=>prisma.$disconnect());
