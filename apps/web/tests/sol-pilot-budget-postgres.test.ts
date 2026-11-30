import { randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect,it } from "vitest";
import { reservePilotCalls,releaseUnusedPilotText } from "../src/lib/sol-pilot-budget";

it.skipIf(!process.env.SOL_AGENT_TEST_DB)("shares caps across workers and only releases confirmed unused text reservations",async()=>{
  const url=new URL(process.env.SOL_AGENT_TEST_DB!);
  if(url.hostname!=="127.0.0.1" || url.pathname!=="/sol_agent_test" || url.href!==process.env.DATABASE_URL)throw Error("isolated DB required");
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
