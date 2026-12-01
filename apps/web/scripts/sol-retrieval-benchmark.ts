import { readFile } from "node:fs/promises";
import { prisma } from "@brandai/db";
import { SolImageMeasurements } from "@brandai/contracts";
import { requireActiveEditor } from "../src/lib/inspiration/access";
import { resolveLibrary } from "../src/lib/inspiration/library";
import { activeRecords } from "../src/lib/inspiration/replica";
import { assertSnapshotReadScope,isSnapshotRelease,snapshotCatalogPage } from "../src/lib/inspiration/snapshot-catalog";
import { currentCases,requireEnabled } from "../src/lib/inspiration/service";
import { hashStudioPayload } from "../src/lib/studio-generation-policy";
import { measurementKey } from "../src/lib/inspiration/sol-image-measurements";
import { evaluateResearchLibrary,researchCorpusFingerprint,RetrievalExperiment } from "../src/lib/inspiration/sol-retrieval-evaluation";

async function run(){
  const path=process.argv[2];
  if(!path)throw new Error("MISSING_LOCAL_EXPERIMENT_FILE");
  const args=RetrievalExperiment.parse(JSON.parse(await readFile(path,"utf8")));
  const {workspaceId,userId,projectId}=args;
  async function checkProject(){
    requireEnabled();
    await requireActiveEditor(workspaceId,userId);
    if(!await prisma.project.findFirst({where:{id:projectId,workspaceId,archivedAt:null},select:{id:true}}))throw new Error("PROJECT_UNAVAILABLE");
  }
  await checkProject();
  const library=await resolveLibrary(workspaceId,args.libraryId), {release}=await activeRecords(library,{skipSnapshotRecords:true});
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
  const result=evaluateResearchLibrary(args,library.id,cases,measured);
  await checkProject();
  const fresh=cases.length?(await currentCases(workspaceId,library.id,cases.map(c=>c.caseId))).cases.filter(c=>c.analysisAllowed):[];
  if(researchCorpusFingerprint({workspaceId,libraryId:library.id},fresh)!==result.inventory.corpusSha256)throw new Error("CORPUS_CHANGED");
  console.log(JSON.stringify(result,null,2));
}
run().catch((e:unknown)=>{
  // No secrets, query bodies, asset titles or model outputs in terminal logs.
  const message=e instanceof Error&&/^[A-Z_]+$/.test(e.message)?e.message:"SCOPE_OR_INPUT_UNAVAILABLE";
  process.stderr.write(message+"\n");process.exitCode=1;
}).finally(()=>prisma.$disconnect());
