import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect,it,vi } from "vitest";
import { readPilotBudget,reservePilotCalls,releaseUnusedPilotText,reviewBudgetEvidence } from "../src/lib/sol-pilot-budget";
import { bindTestPilot, bindTestFlashReuse, bindTestMediaWindow } from "./sol-pilot-fixture";

function requireTestDatabase() {
  const url=new URL(process.env.SOL_AGENT_TEST_DB!);
  if(url.hostname!=="127.0.0.1" || url.pathname!=="/sol_agent_test" || url.href!==process.env.DATABASE_URL)throw Error("isolated DB required");
}

it.skipIf(!process.env.SOL_AGENT_TEST_DB)("shares caps across workers and only releases confirmed unused text reservations",async()=>{
  requireTestDatabase();
  const scope={bindingId:randomUUID(),userId:"pilot",workspaceId:"workspace"};
  try {
    for(const [op,limit] of [["generate",2],["edit",1],["vision",1]] as const){
      const calls=await Promise.allSettled(Array.from({length:limit+3},()=>prisma.$transaction(tx=>reservePilotCalls(tx,scope,op,1))));
      expect(calls.filter(r=>r.status==="fulfilled")).toHaveLength(limit);
      for(const r of calls)if(r.status==="rejected")expect(r.reason).toMatchObject({status:429});
    }
    for(let i=0;i<4;i++)expect(await prisma.$transaction(tx=>reservePilotCalls(tx,scope,"text",8))).toBe(8);
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,scope,"text",1))).rejects.toMatchObject({status:429});
    await prisma.$transaction(tx=>releaseUnusedPilotText(tx,scope,2));
    expect(await prisma.$transaction(tx=>reservePilotCalls(tx,scope,"text",8))).toBe(2);
  }finally{await prisma.$executeRaw`DELETE FROM "SolPilotUsage" WHERE "bindingId"=${scope.bindingId}`;}
});

it.skipIf(!process.env.SOL_AGENT_TEST_DB)("shares a lower approved allowance across concurrent worker reservations",async()=>{
  requireTestDatabase();
  const scope={bindingId:randomUUID(),userId:"pilot",workspaceId:"workspace"};
  vi.stubEnv("DEEPFLARE_V2_ENABLED","1");
  vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",scope.workspaceId);
  bindTestPilot(scope.userId);
  bindTestFlashReuse({activeRound:scope.bindingId,round:scope.bindingId,textLimit:24});
  try {
    expect(await readPilotBudget(scope)).toMatchObject({text:{limit:24,used:0,state:"available"},generate:{limit:0,used:0,state:"unconfigured"}});
    const results=await Promise.allSettled(Array.from({length:5},()=>prisma.$transaction(tx=>reservePilotCalls(tx,scope,"text",8))));
    expect(results.filter(result=>result.status==="fulfilled").map(result=>result.value)).toEqual([8,8,8]);
    for(const result of results)if(result.status==="rejected")expect(result.reason).toMatchObject({status:429});
    expect((await readPilotBudget(scope)).text).toEqual({limit:24,used:24,remaining:0,state:"exhausted"});
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,scope,"text",1))).rejects.toMatchObject({status:429});
  }finally{
    vi.unstubAllEnvs();
    await prisma.$executeRaw`DELETE FROM "SolPilotUsage" WHERE "bindingId"=${scope.bindingId}`;
  }
});

it.skipIf(!process.env.SOL_AGENT_TEST_DB)("keeps the previous media ledger while applying the new one-image cap across workers",async()=>{
  requireTestDatabase();
  const suffix=randomUUID().replaceAll("-","");
  const prior={bindingId:"sol-product-20261202-media-test-"+suffix,generateLimit:2};
  const next={bindingId:"sol-product-20261205-media-test-"+suffix,generateLimit:1};
  const {scope:previous}=bindTestMediaWindow(prior);
  try {
    expect(await prisma.$transaction(tx=>reservePilotCalls(tx,previous,"generate",2))).toBe(2);
    const {scope}=bindTestMediaWindow(next);
    const opening=await readPilotBudget(scope);
    expect(opening.generate).toMatchObject({limit:1,used:0});
    const contenders=await Promise.allSettled(Array.from({length:5},()=>
      prisma.$transaction(tx=>reservePilotCalls(tx,scope,"generate",1))));
    expect(contenders.filter(result=>result.status==="fulfilled").map(result=>result.value)).toEqual([1]);
    for(const result of contenders)if(result.status==="rejected")expect(result.reason).toMatchObject({status:429});
    const latest=await readPilotBudget(scope);
    expect(latest.generate).toEqual({limit:1,used:1,remaining:0,state:"exhausted"});
    bindTestMediaWindow({...next,expiresAt:Math.floor(Date.now()/1000)-1});
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,scope,"edit",1))).rejects.toMatchObject({status:503});
    expect(await prisma.solPilotUsage.findMany({where:{bindingId:{in:[prior.bindingId,next.bindingId]}},
      select:{bindingId:true,operation:true,used:true},orderBy:{bindingId:"asc"}})).toEqual([
      {bindingId:prior.bindingId,operation:"generate",used:2},
      {bindingId:next.bindingId,operation:"generate",used:1},
    ]);
  }finally{
    vi.unstubAllEnvs();
    await prisma.solPilotUsage.deleteMany({where:{bindingId:{in:[prior.bindingId,next.bindingId]}}});
  }
});

it.skipIf(!process.env.SOL_AGENT_TEST_DB)("isolates six project allocations, keeps ambiguous charges and settles both text ledgers",async()=>{
  requireTestDatabase();
  const prefix=randomUUID();
  const plan=Array.from({length:6},(_,i)=>({projectId:prefix+"-"+i,text:4,generate:i<2?1:0,edit:i===2?1:0,vision:i===3?2:0}));
  const hash=createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0,32);
  const bindingId="sol-product-20261210-media-alloc-"+hash;
  const {scope}=bindTestMediaWindow({bindingId,textLimit:24,generateLimit:2,editLimit:1,visionLimit:2});
  vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES",JSON.stringify(plan));
  const forProject=(i:number)=>({...scope,projectId:plan[i]!.projectId});
  const reserve=(i:number,op:"text"|"generate"|"edit"|"vision",wanted=1)=>
    prisma.$transaction(tx=>reservePilotCalls(tx,forProject(i),op,wanted));
  try {
    const concurrent=await Promise.allSettled([reserve(0,"text",8),reserve(0,"text",8),reserve(1,"text",8)]);
    expect(concurrent.filter(r=>r.status==="fulfilled").map(r=>r.value)).toEqual([4,4]);
    await prisma.$transaction(tx=>releaseUnusedPilotText(tx,forProject(0),2));
    await expect(reserve(0,"text",8)).resolves.toBe(2);
    await expect(reserve(2,"text",3)).resolves.toBe(3);
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,forProject(2),"text",8,2))).rejects.toMatchObject({status:429});
    expect((await readPilotBudget(forProject(2))).text).toMatchObject({used:3,remaining:1});
    await expect(reserve(2,"text",1)).resolves.toBe(1);
    for(let i=3;i<6;i++)await expect(reserve(i,"text",8)).resolves.toBe(4);
    expect(await prisma.solPilotUsage.findUnique({where:{bindingId_operation:{bindingId,operation:"text"}}})).toMatchObject({used:24});
    const contenders=await Promise.allSettled([reserve(0,"generate"),reserve(0,"generate"),reserve(1,"generate")]);
    expect(contenders.filter(r=>r.status==="fulfilled")).toHaveLength(2);
    await expect(reserve(1,"edit")).rejects.toMatchObject({status:429});
    await expect(reserve(2,"edit")).resolves.toBe(1);
    await expect(reserve(0,"vision")).rejects.toMatchObject({status:429});
    await expect(reserve(3,"vision",4)).resolves.toBe(2);
    expect((await readPilotBudget(forProject(0))).text).toEqual({limit:4,used:4,remaining:0,state:"exhausted"});
    await expect(prisma.$transaction(tx=>reservePilotCalls(tx,scope,"text",1))).rejects.toMatchObject({status:503});
    vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES",JSON.stringify(plan.slice(1)));
    await expect(reserve(3,"vision")).rejects.toMatchObject({status:503});
    vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES","");
    await expect(reserve(3,"text")).rejects.toMatchObject({status:503});
  }finally{
    vi.unstubAllEnvs();
    await prisma.solPilotUsage.deleteMany({where:{bindingId:{in:[bindingId,...plan.map(p=>bindingId+":"+p.projectId)]}}});
  }
});

it("requires a matching published file, a server-returned archive or a verified saved layer for review credit",()=>{
  const file={versionId:"v1",sha256:"hash",width:24,height:24};
  const base={reviewRequested:true,researchRequested:false,selectedVersion:"v1",targetSha256:"hash",
    work:[{requestId:"req",briefId:"parent",kind:"initial" as const,draftNumber:1,requestedRatio:null,
      status:"SUCCEEDED",archive:["SUCCEEDED"],archiveState:"READY",versions:["v1"],files:[file]}]};
  expect(reviewBudgetEvidence({...base,work:[]})).toBeUndefined();
  expect(reviewBudgetEvidence({...base,selectedVersion:"other"})).toBeUndefined();
  expect(reviewBudgetEvidence({...base,targetSha256:"other"})).toBeUndefined();
  expect(reviewBudgetEvidence({...base,work:[{...base.work[0]!,files:[]}],returnedRequests:["req"]})).toBeUndefined();
  expect(reviewBudgetEvidence({...base,work:[{...base.work[0]!,status:"RUNNING"}]})).toBeUndefined();
  expect(reviewBudgetEvidence({...base,researchRequested:true,selectedLayerVersion:"layer"})).toBeUndefined();
  expect(reviewBudgetEvidence({...base,reviewRequested:false})).toBeUndefined();
  expect(reviewBudgetEvidence(base)).toBe("selected_archive");
  expect(reviewBudgetEvidence({...base,selectedVersion:null,returnedRequests:["req"]})).toBe("returned_archive");
  expect(reviewBudgetEvidence({...base,work:[],selectedLayerVersion:"layer"})).toBe("saved_layer");
});

it.skipIf(!process.env.SOL_AGENT_TEST_DB)("protects review text against research and media prechecks, preserving both early and late reviews",async()=>{
  requireTestDatabase();
  const plan=[{projectId:randomUUID(),text:6,generate:1,edit:1,vision:1,reviewText:2}];
  const hash=createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0,32);
  const bindingId="sol-product-20261210-media-alloc-"+hash;
  const {scope}=bindTestMediaWindow({bindingId,textLimit:6,generateLimit:1,editLimit:1,visionLimit:1});
  vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES",JSON.stringify(plan));
  const task={...scope,projectId:plan[0]!.projectId};
  const ledger=bindingId+":"+task.projectId;
  const general=()=>prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",8));
  const review=(n:number)=>prisma.$transaction(tx=>reservePilotCalls(tx,task,"text",n,1,"selected_archive"));
  try{
    await expect(review(1)).resolves.toBe(1);
    await expect(general()).resolves.toBe(4);
    expect(await readPilotBudget(task)).toMatchObject({text:{remaining:1,generalRemaining:0,reviewOnlyRemaining:1},generate:{state:"requires_text"}});
    await prisma.$transaction(tx=>releaseUnusedPilotText(tx,task,1));
    await expect(general()).resolves.toBe(1);
    await expect(general()).rejects.toMatchObject({status:429});
    await expect(review(2)).resolves.toBe(1);
    await prisma.$transaction(tx=>releaseUnusedPilotText(tx,task,1,"selected_archive"));
    await expect(general()).rejects.toMatchObject({status:429});
    await expect(review(1)).resolves.toBe(1);
    const rows=await prisma.solPilotUsage.findMany({where:{bindingId:{in:[bindingId,ledger,ledger+":general"]}},select:{bindingId:true,used:true}});
    expect(new Map(rows.map(r=>[r.bindingId,r.used]))).toEqual(new Map([[bindingId,6],[ledger,6],[ledger+":general",4]]));
    vi.stubEnv("SOL_PILOT_PROJECT_ALLOWANCES",JSON.stringify([{...plan[0],reviewText:1}]));
    await expect(general()).rejects.toMatchObject({status:503});
  }finally{
    vi.unstubAllEnvs();
    await prisma.solPilotUsage.deleteMany({where:{bindingId:{in:[bindingId,ledger,ledger+":general"]}}});
  }
});
