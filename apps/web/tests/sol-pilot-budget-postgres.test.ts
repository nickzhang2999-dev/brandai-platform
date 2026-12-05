import { randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect,it,vi } from "vitest";
import { readPilotBudget,reservePilotCalls,releaseUnusedPilotText } from "../src/lib/sol-pilot-budget";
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
