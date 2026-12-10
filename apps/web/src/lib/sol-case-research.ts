import {createHash,randomUUID} from "node:crypto";
import {prisma} from "@brandai/db";
import type {SolCaseResearchCommand} from "@brandai/contracts";
import {ApiException} from "./api-exception";
import {isDeepFlareV2Enabled} from "./deepflare-v2/feature";
import {inspirationEnabled} from "./inspiration/config";
import {PosterSources, liveSourceCards, readReferenceEvidence, searchPosterSources} from "./sol-poster-references";
import {requireStudioMaterialProject} from "./studio-materials";

const active=["queued","researching","reranking"];
type Scope={workspaceId:string;projectId:string;authorId:string};
async function authorize(s:Scope,write=false){
  if(!isDeepFlareV2Enabled(s.workspaceId) || !inspirationEnabled())throw new ApiException(404,"当前工作区尚未开放案例研究。");
  await requireStudioMaterialProject(s.workspaceId,s.authorId,s.projectId,write);
}

export async function requestResearch(s:Scope,command:SolCaseResearchCommand){
  await authorize(s,true);
  if(command.action==="cancel"){
    const row=await prisma.solCaseResearch.findFirst({where:{...s,id:command.id},select:{id:true}});
    if(!row)throw new ApiException(404,"找不到这次研究。");
    await prisma.solCaseResearch.updateMany({where:{...s,id:command.id,state:{in:active}},data:{state:"cancelled"}});
    return;
  }
  const id=createHash("sha256").update(JSON.stringify([s.workspaceId,s.projectId,s.authorId,command.requestId])).digest("hex");
  await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(1203,hashtext(${JSON.stringify([s.workspaceId,s.projectId,s.authorId])}))::text`;
    const prior=await tx.solCaseResearch.findUnique({where:{id}});
    if(prior){
      if(prior.mode!==command.mode || prior.query!==command.query)throw new ApiException(409,"这次请求已用于其他研究。");
      return;
    }
    if(await tx.solCaseResearch.findFirst({where:{...s,state:{in:active}}}))throw new ApiException(409,"已有一项案例研究正在进行。");
    await tx.solCaseResearch.create({data:{...s,id,mode:command.mode,query:command.query}});
  });
}

/** Called only by the authorized reference tool. Identical project/user/topic work is reusable across turns. */
export async function agentCaseResearch(scope:Scope,query:string){
  await authorize(scope,true);
  const find=()=>prisma.solCaseResearch.findFirst({where:{...scope,query,mode:"deep"},orderBy:[{createdAt:"desc"},{id:"desc"}]});
  let job=await find();
  if(!job){
    try{await requestResearch(scope,{action:"start",requestId:randomUUID(),mode:"deep",query});}
    catch(error){if(!(error instanceof ApiException) || error.status!==409)throw error;}
    job=await find();
  }
  if(!job)return {state:"busy" as const};
  if(job.state==="cancelled" || job.state==="failed" || job.state==="queued" || job.state==="researching" || job.state==="reranking")
    return {state:job.state} as const;
  if(job.state!=="complete" || !job.deep)return {state:"failed" as const};
  const sources=PosterSources.parse(job.deep);
  const cards=await liveSourceCards(prisma,scope.workspaceId,scope.projectId,sources.candidates,sources.imageMatches);
  if(cards.length!==sources.candidates.length)return {state:"withdrawn" as const};
  await authorize(scope);
  return {state:"complete" as const,sources,cards};
}

export async function latestResearch(s:Scope){
  await authorize(s);
  const row=await prisma.solCaseResearch.findFirst({where:s,orderBy:[{createdAt:"desc"},{id:"desc"}]});
  if(!row)return null;
  const view={id:row.id,mode:row.mode,state:row.state,query:row.query};
  if(row.state==="cancelled")return {...view,fast:[],cases:[]};
  const fast=row.fast ? PosterSources.parse(row.fast) : null;
  const final=row.deep ? PosterSources.parse(row.deep) : fast;
  const fastCards=fast ? await liveSourceCards(prisma,s.workspaceId,s.projectId,fast.candidates) : [];
  if(row.state!=="complete" || !final)return {...view,fast:fastCards,cases:[]};
  const current=await liveSourceCards(prisma,s.workspaceId,s.projectId,final.candidates,final.imageMatches);
  const keys=final.candidates.filter(key=>current.some(card=>card.id===key.id && card.version===key.version)).slice(0,4);
  const cases=await readReferenceEvidence(prisma,s.workspaceId,s.projectId,keys,row.query,undefined,0,undefined,
    {measurements:false,imageMatches:final.imageMatches});
  await authorize(s);
  return {...view,fast:fastCards,cases,withdrawn:current.length<final.candidates.length};
}

/** The database row is the queue. A stale lease may replay local reads, never a model call. */
export async function processResearch(){
  const row=await prisma.solCaseResearch.findFirst({where:{OR:[{state:"queued"},
    {state:{in:["researching","reranking"]},updatedAt:{lt:new Date(Date.now()-120_000)}}]},
    orderBy:{createdAt:"asc"}});
  if(!row)return false;
  let state=row.state==="reranking"?"reranking":"researching";
  let lease=new Date();
  const identity={id:row.id};
  const claim=await prisma.solCaseResearch.updateMany({where:{...identity,state:row.state,updatedAt:row.updatedAt},data:{state,updatedAt:lease}});
  if(!claim.count)return true;
  const lookup={kind:"inspiration" as const,query:row.query,year:null,mode:"fuzzy" as const};
  try{
    await authorize(row,true);
    if(state==="researching"){
      const fast=await searchPosterSources(row.workspaceId,row.projectId,lookup,undefined,undefined,undefined,"fast");
      const nextLease=new Date();
      const next=row.mode==="deep"?"reranking":"complete";
      const saved=await prisma.solCaseResearch.updateMany({where:{...identity,state,updatedAt:lease},data:{fast,state:next,updatedAt:nextLease}});
      if(!saved.count || next==="complete")return true;
      state=next;
      lease=nextLease;
    }
    const deep=await searchPosterSources(row.workspaceId,row.projectId,lookup,undefined,undefined,undefined,"deep");
    await prisma.solCaseResearch.updateMany({where:{...identity,state,updatedAt:lease},data:{deep,state:"complete"}});
  }catch{
    await prisma.solCaseResearch.updateMany({where:{...identity,state,updatedAt:lease},data:{state:"failed"}});
  }
  return true;
}

export function startSolResearchWorker(){
  let closed=false, timer:NodeJS.Timeout, current:Promise<void>|undefined;
  function schedule(delay:number){
    timer=setTimeout(()=>{current=run();},delay).unref();
  }
  async function run(){
    let delay=3000;
    try{if(inspirationEnabled() && await processResearch())delay=100;}
    catch{console.error("[sol-research] queue unavailable");delay=10000;}
    if(!closed)schedule(delay);
  }
  schedule(0);
  return {async close(){closed=true;clearTimeout(timer);await current;}};
}
