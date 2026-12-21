// Signed library → board → real PostgreSQL / Rust / DSH. Only the model is a loopback fixture.
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { prisma } from "@brandai/db";
import { saveBoard } from "@/lib/inspiration/boards";
import { canonical, sha256, type PublishedCase } from "@/lib/inspiration/protocol";
import { applyWithdrawal, installPackage } from "@/lib/inspiration/replica";
import { createPosterBrief, posterBriefPage, readCanvasBrief, runPosterBrief } from "@/lib/sol-poster-brief";
import { cleanupBriefFixture, prepareBriefFixture, streamBriefStep } from "./sol-brief-postgres-fixture";
import { bindTestPilot } from "./sol-pilot-fixture";

vi.mock("@/lib/api", async () => ({
  requireUser:async()=>({id:owner}),
  ApiException:(await import("../src/lib/api-exception")).ApiException,
}));
vi.mock("../src/lib/studio-generation-queue",()=>({enqueueStudioGeneration:vi.fn()}));
vi.mock("../src/lib/studio-generation-artifacts-queue",()=>({enqueueStudioArtifact:vi.fn()}));
vi.mock("@/lib/queue",()=>({connection:{},queuePrefix:"sol-fixture",enqueueImagePreview:vi.fn()}));

const db=process.env.SOL_AGENT_TEST_DB, owner=randomUUID(), ws=randomUUID();
const libraryId=randomUUID(), title="同名合成展览";
const library={id:libraryId,kind:"SHARED" as const,ownerId:owner,legacyWorkspaceId:null};
const recipient={kind:"library",origin:"https://library.example.invalid",library_id:libraryId};
const created_at="2026-11-02T00:00:00Z";

async function installCases() {
  const key=generateKeyPairSync("ed25519"), keys={test:key.publicKey.export({type:"spki",format:"pem"}).toString()};
  function signed(payload:object) {
    const value={...payload,key_id:"test"};
    const signature=sign(null,Buffer.from(canonical(value)),key.privateKey).toString("base64");
    return Buffer.from(JSON.stringify({...value,signature}));
  }
  await prisma.inspirationLibraryIdentity.create({data:{id:libraryId,ownerId:owner}});
  await prisma.inspirationLibrary.create({data:library});
  const files=new Map<string,Buffer>(), permissions={analysis:"allowed",display:"allowed",export:"allowed"};
  const cases=[
    {case_id:"amber-case",revision:2,summary_zh:"琥珀色背景",text:"光斑落在右上角",background:"#885522"},
    {case_id:"jade-case",revision:3,summary_zh:"玉色背景",text:"左侧留出三分之一",background:"#337755"},
  ];
  const records=await Promise.all(cases.map(async ({case_id,revision,summary_zh,text,background})=>{
    const image=await sharp({create:{width:3,height:3,channels:3,background}}).png().toBuffer();
    const digest=sha256(image), path="images/"+digest+".png", image_id=case_id+"-image";
    files.set(path,image);
    const c:PublishedCase={case_id,revision,title,summary_zh,brand_or_team:"Synthetic",review_status:"approved",
      display_permission:"allowed",permissions,analysis_version:"v1",model_version:"none",tags:{industry:["culture"],medium:["poster"]},
      sources:[{source_id:"s1",url:"https://source.example.invalid/case",display_permission:"allowed",permissions}],
      images:[{image_id,source_id:"s1",path,display_permission:"allowed",permissions}],
      claims:[{claim_id:"claim",kind:"visual_observation",text,source_ids:["s1"],image_ids:[image_id]}],
      editorial:{publication_use_basis:{schema_version:2,policy_id:"synthetic-policy",policy_sha256:"a".repeat(64),
        purpose:"company_internal_inspiration",authorized_at:created_at,source_id:"potw",asset_id:case_id,revision,
        sha256:digest,input_binding:"b".repeat(64),recipient,authorization_source:"operator_policy"}}};
    return JSON.stringify({op:"upsert",case_id,revision,case:c,content_hash:sha256(canonical(c))});
  }));
  files.set("records.jsonl",Buffer.from(records.join("\n")+"\n"));
  const envelope={schema_version:2,recipient,sequence:1,created_at};
  const manifest=signed({...envelope,release_id:"r1",kind:"full",parent_release_id:null,taxonomy_version:"nova-1",
    records_count:records.length,files:[...files].map(([path,data])=>({path,size:data.length,sha256:sha256(data)}))});
  await installPackage(library,manifest,files,keys);
  return (sequence:number,case_ids:string[])=>applyWithdrawal(library,signed({...envelope,sequence,case_ids}),keys);
}

it.skipIf(!db || !process.env.SOL_DSH_EXECUTABLE || !process.env.SOL_DSH_MODULE_ROOT)(
  "keeps same-title board evidence ordered and text-only, then redacts and refuses withdrawn evidence", async()=>{
    if(db!==process.env.DATABASE_URL || new URL(db!).hostname!=="127.0.0.1" ||
      new URL(db!).pathname!=="/sol_agent_test")throw Error("Dedicated loopback database required");
    const home=await mkdtemp(join(tmpdir(),"sol-inspiration-pg-"));
    const requests:string[]=[], steps=["skill","get_project_context",undefined];
    const primarySkill="design-research", recommendation="左侧留白放标题，右上角用暖光。";
    let beforeAnswer:(()=>Promise<void>)|undefined;
    let gatewayError:unknown;
    const server=createServer(async(req,res)=>{
      try {
        let raw="";
        for await(const chunk of req)raw+=chunk;
        const tool=steps[requests.length % steps.length];
        requests.push(JSON.parse(raw).messages.map((m:{content:unknown})=>typeof m.content==="string"?m.content:JSON.stringify(m.content)).join("\n"));
        if(!tool && beforeAnswer)await beforeAnswer();
        streamBriefStep(res,requests.length,tool,tool==="skill"?{name:primarySkill}:{},{primarySkill,recommendation});
      } catch(error) {
        gatewayError=error;
        res.writeHead(500).end();
      }
    });
    try {
      const {p,scope}=await prepareBriefFixture(server,home,owner,ws);
      for(const [key,value] of Object.entries({
        VITE_GIT_BRANCH:"df-2-sol",NOVART_DATA_SCOPE:"novart_preview_df_2_sol",DF_WORKER_ROLE:"all",
        SOL_DSH_ENABLED:"1",DEEPFLARE_V2_ENABLED:"1",DEEPFLARE_V2_WORKSPACE_IDS:ws,SOL_OMNI_METHODS_ENABLED:"false",
        INSPIRATION_SHARED_LIBRARY_ID:libraryId,INSPIRATION_ENABLED:"true",INSPIRATION_RECEIVER_ORIGIN:recipient.origin,
      }))vi.stubEnv(key,value);
      bindTestPilot(owner,process.env.SOL_DSH_MODEL_URL!,owner);
      const withdraw=await installCases();
      const board=await saveBoard({workspaceId:ws,userId:owner},{name:"音箱参考",projectId:p.id,items:[
        {libraryId,caseId:"jade-case",revision:3,imageId:"jade-case-image",aspect:"构图",note:"留给标题"},
        {libraryId,caseId:"amber-case",revision:2,aspect:"光影",avoid:"避免复制标识"},
      ]});
      const inspiration=board.items.map(({card,...ref})=>ref);
      const message="对照这两个同名展览案例，给音箱一条文字建议。";
      const submit=(refs=inspiration)=>createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message,access:"suggest",inspiration:refs}});
      const brief=await submit();
      await runPosterBrief(brief.id);
      if(gatewayError)throw gatewayError;
      const receipt=await readCanvasBrief(ws,p.id,owner,brief.id);
      expect(receipt,receipt.error??"missing text advice").toMatchObject({status:"SUCCEEDED",result:null,
        review:{recommendation,editInstruction:null},inspiration:inspiration.map(ref=>({...ref,title}))});
      expect(receipt.design).toBeUndefined();
      expect(requests).toHaveLength(3);
      const prompt=requests[0]!;
      expect(prompt).toContain(message);
      const context=prompt.split("\n").find(line=>line.startsWith('{"references":'));
      expect(JSON.parse(context??"null")).toEqual({references:[
        {number:1,title,revision:3,image:1,aspect:"构图",note:"留给标题",caseSummary:"玉色背景",observations:[{image:1,text:"左侧留出三分之一"}]},
        {number:2,title,revision:2,aspect:"光影",avoid:"避免复制标识",caseSummary:"琥珀色背景",observations:[{image:1,text:"光斑落在右上角"}]},
      ]});
      for(const secret of [libraryId,"jade-case","amber-case","source.example.invalid","data:image/"])
        expect(requests.join("")).not.toContain(secret);

      const followup="继续细化第二例的光线，仍保留第一例的留白。";
      const resumed=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message:followup,access:"suggest",parentId:brief.id}});
      await runPosterBrief(resumed.id);
      const continued=await readCanvasBrief(ws,p.id,owner,resumed.id);
      expect(continued,continued.error??"missing continuation").toMatchObject({status:"SUCCEEDED",result:null,
        conversation:{resumed:true},inspiration:receipt.inspiration,review:{recommendation,editInstruction:null}});
      expect(requests).toHaveLength(6);
      expect(requests[3]).toContain(followup);
      expect(requests[3]!.split("\n")).toContain(context);
      await expect(createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message:"按这个建议改图。",access:"prepare-edit",parentId:resumed.id}})).rejects.toMatchObject({status:409});

      // Revoke while an answer is in flight. Neither it nor another
      // accepted but unstarted turn may publish text or mint a checkpoint.
      const running=await submit();
      beforeAnswer=()=>withdraw(1,["jade-case"]);
      await runPosterBrief(running.id);
      if(gatewayError)throw gatewayError;
      beforeAnswer=undefined;
      expect(requests).toHaveLength(9);
      expect(await prisma.asyncTask.findUnique({where:{id:running.id},select:{status:true,resultJson:true}}))
        .toEqual({status:"FAILED",resultJson:null});
      await expect(submit()).rejects.toMatchObject({status:409});
      const old=await readCanvasBrief(ws,p.id,owner,brief.id);
      expect(old).toMatchObject({status:"SUCCEEDED",inspirationStale:true,result:null});
      const pending=await submit(inspiration.slice(1));
      await withdraw(2,["jade-case","amber-case"]);
      await runPosterBrief(pending.id);
      expect(await readCanvasBrief(ws,p.id,owner,pending.id)).toMatchObject({status:"FAILED",inspirationStale:true});
      const page=await posterBriefPage(ws,p.id,owner);
      expect(page.rows.find(row=>row.id===brief.id)).toMatchObject({inspirationStale:true});
      for(const removed of [message,followup,recommendation,title,"留给标题","避免复制标识","jade-case","amber-case"])
        expect(JSON.stringify({page,old})).not.toContain(removed);
      expect(requests).toHaveLength(9);
      expect(await prisma.solSessionCheckpoint.count({where:{workspaceId:ws}})).toBe(1);
      expect(await prisma.generation.count({where:{workspaceId:ws}})).toBe(0);
    } finally {
      await cleanupBriefFixture(server,home,owner,ws);
      await prisma.inspirationImageReceipt.deleteMany({where:{ownerId:owner}});
      await prisma.inspirationLibraryIdentity.deleteMany({where:{id:libraryId}});
      vi.unstubAllEnvs();
    }
  },30000);
