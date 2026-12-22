// Dedicated loopback PostgreSQL and real DSH. No external providers or Redis.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, open } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { cleanupBriefFixture, prepareBriefFixture, streamBriefStep } from "./sol-brief-postgres-fixture";
import { prisma } from "@brandai/db";
import { bindTestPilot } from "./sol-pilot-fixture";
import { createPosterBrief, runPosterBrief, posterBriefPage, readMethodBrief } from "@/lib/sol-poster-brief";
import { runOmniVerification } from "@/lib/sol-omni-verification";
import { detail, resetReader, response, search, stubReader, url } from "./sol-omni-methods-fixture";

// The service entry receives an authenticated user ID. Membership and all writes use PostgreSQL.
vi.mock("@/lib/api", async () => ({
  requireUser:async()=>({id:owner}),
  ApiException: (await import("../src/lib/api-exception")).ApiException,
}));
// External generation stays disconnected. The original PostgreSQL intake and quota run in full.
vi.mock("../src/lib/studio-generation-policy",async load=>({...await load<object>(),requireStudioGenerationServices:vi.fn()}));
vi.mock("../src/lib/studio-generation-queue",()=>({enqueueStudioGeneration:vi.fn()}));
vi.mock("../src/lib/studio-generation-artifacts-queue",()=>({enqueueStudioArtifact:vi.fn(async()=>true)}));
// Drive actual worker handlers directly. Queue construction would otherwise start unrelated Redis consumers.
vi.mock("@/lib/queue",()=>({connection:{},queuePrefix:"sol-fixture",enqueueImagePreview:vi.fn()}));

vi.mock("@/lib/sol-omni-methods-protocol", async original => {
  const protocol = await original<typeof import("@/lib/sol-omni-methods-protocol")>();
  return { ...protocol, OMNI_ORIGIN_HASH: protocol.omniDigest("https://omni.invalid") };
});
vi.mock("node:fs/promises", async original => ({
  ...await original<typeof import("node:fs/promises")>(), open: vi.fn(),
}));
afterEach(resetReader);

const speakerBrief = "同一款音箱有三种颜色，想让人一眼看出是同一系列。请用 Omni 找一种方法，给两个文字方向。";
const use = { application:"三款音箱的标题下沿都距机身一个字高。", check:"遮住品牌，混排缩略图，看能否归到同一组。" };
const searchTool = "search_omni_methods";
const readTool = "read_omni_method";
const id = () => "omnidsh" + randomBytes(12).toString("hex");
const owner = id(), ws = id(), db = process.env.SOL_AGENT_TEST_DB;

it.skipIf(!db || !process.env.SOL_DSH_EXECUTABLE || !process.env.SOL_DSH_MODULE_ROOT)(
  "stores a text-only Omni result and requires a fresh, single-use verification for each open", async () => {
    if (db !== process.env.DATABASE_URL || new URL(db!).hostname !== "127.0.0.1" ||
        new URL(db!).pathname !== "/sol_agent_test") throw Error("Dedicated loopback database required");
    const home = await mkdtemp(join(tmpdir(), "sol-omni-pg-"));
    let gatewayError: unknown;
    let index = 0, methodRef = "", revoked = false;
    const steps = ["skill", searchTool, readTool];
    const skill = "design-research", recommendation = "固定标题间距的做法待试。";
    const first = { title:"主色序列", idea:"每张用一种主色，音箱和标题保持一字距离。" };
    const second = { title:"单色暗场", idea:"各自用暗背景，标题与音箱距离统一。" };
    const revised = { title:"彩色轮廓", idea:"音箱以边光区别颜色，标题改为侧排。" };
    const variation = { application:"沿机身左侧排标题，留一字宽。", check:"缩到手机大小，检查反光是否影响侧排文字。" };
    let round=0;
    const server = createServer(async (req, res) => {
      try {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const tool = steps[index++ % 4];
        if (tool === readTool) methodRef = JSON.parse(JSON.parse(raw).messages.at(-1).content).items[0].methodRef;
        const args = tool === "skill" ? {name:skill} : tool === searchTool ? {q:"系列"} : {methodRef};
        const items=round===0 ? [first,second].map(item=>({...item,methodUses:[{methodRef,...use}]})) :
          [{title:"越界替换第一稿",idea:"不应被保留。"}, {...revised,methodUses:[{methodRef,...variation}]}];
        const answer = {primarySkill:skill, recommendation, directions:{items}};
        streamBriefStep(res,index,tool,args,answer);
      } catch (error) {
        gatewayError = error;
        res.writeHead(500).end();
      }
    });
    try {
      const {p,scope}=await prepareBriefFixture(server,home,owner,ws);
      const http = stubReader({workspaceId:ws,userId:owner,projectId:p.id},owner);
      // Only virtualize the mounted reader. Session checkpoints use real files.
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      const {tokenPath} = await import("./sol-omni-methods-fixture");
      const reader = await open(tokenPath,"r");
      vi.mocked(open).mockImplementation((path,flags,mode) =>
        path === tokenPath ? Promise.resolve(reader) : actual.open(path,flags,mode));
      http.mockImplementation(async endpoint => String(endpoint).startsWith(url+"?") ? response(search)
        : revoked ? response({},404) : response(detail));
      bindTestPilot(owner, process.env.SOL_DSH_MODEL_URL!, owner);
      // Valid-looking configuration with a stale mount must fail before the
      // first paid text step. A fresh user request must work after rotation.
      const expectedSha = process.env.SOL_OMNI_METHODS_READ_TOKEN_SHA256!;
      vi.stubEnv("SOL_OMNI_METHODS_READ_TOKEN_SHA256", "f".repeat(64));
      const blocked = await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message:speakerBrief,access:"suggest"}});
      await runPosterBrief(blocked.id);
      expect(index, "model dispatches before reader verification").toBe(0);
      expect(http).not.toHaveBeenCalled();
      expect(await prisma.solPilotUsage.count({where:{bindingId:owner}})).toBe(0);
      expect((await posterBriefPage(ws,p.id,owner)).rows[0]).toMatchObject({
        id:blocked.id,status:"FAILED",result:null,error:expect.stringContaining("未发送模型请求"),
      });
      vi.stubEnv("SOL_OMNI_METHODS_READ_TOKEN_SHA256",expectedSha);
      const brief = await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message:"三种颜色的音箱怎么显得是一组？给两个文字方向。",access:"suggest",researchMode:"deep"}});
      await runPosterBrief(brief.id);
      if (gatewayError) throw gatewayError;
      const page = await posterBriefPage(ws,p.id,owner);
      expect(page.rows[0], page.rows[0]?.error ?? "missing row").toMatchObject({status:"SUCCEEDED",researchMode:"deep",methodAccess:"check",result:null});
      expect(page.rows[0]?.researchStatus).toBeUndefined();
      await expect(createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message:"继续",access:"suggest",researchMode:"independent",parentId:brief.id}})).rejects.toMatchObject({status:409});
      for (const secret of [detail.method_id,recommendation,use.application]) expect(JSON.stringify(page)).not.toContain(secret);
      expect(await prisma.generation.count({where:{workspaceId:ws}})).toBe(0);
      expect(await prisma.solSessionCheckpoint.count({where:{workspaceId:ws}})).toBe(1);
      let reading=brief.id;
      const read = (ticket?:string) => readMethodBrief(ws,p.id,owner,reading,ticket);
      const verify = async () => {
        const pending = await read();
        if (!("ticket" in pending)) throw Error("missing verification ticket");
        await runOmniVerification(pending.ticket);
        return pending.ticket;
      };
      const ticket = await verify();
      await expect(read(ticket)).resolves.toMatchObject({methodAccess:"verified", researchMode:"deep",researchStatus:"applied",result:null,
        review:{recommendation,editInstruction:null,directions:{items:[{...first,methodUses:[{methodId:detail.method_id,...use}]},
          {...second,methodUses:[{methodId:detail.method_id,...use}]}]}}});
      await expect(read(ticket)).rejects.toMatchObject({status:409});
      const expired = await verify();
      await prisma.asyncTask.updateMany({where:{id:expired,workspaceId:ws},data:{expiresAt:new Date(0)}});
      await expect(read(expired)).rejects.toMatchObject({status:409});
      // A resumed model attempts to overwrite both drafts. Only the second
      // proposal and its attribution may change. Re-load the research skill too.
      round=1;
      const follow=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message:"只改第二个方向，保留第一稿。试试彩色边光，标题侧排。",access:"suggest",parentId:brief.id}});
      await runPosterBrief(follow.id);
      if(gatewayError)throw gatewayError;
      const updated=(await posterBriefPage(ws,p.id,owner)).rows[0]!;
      expect(updated,updated.error??"missing revision").toMatchObject({id:follow.id,status:"SUCCEEDED",methodAccess:"check"});
      reading=follow.id;
      await expect(read(await verify())).resolves.toMatchObject({review:{directions:{items:[
        {...first,methodUses:[{methodId:detail.method_id,...use}]},
        {...revised,methodUses:[{methodId:detail.method_id,...variation}]},
      ]}}});
      await expect(createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message:"直接改图",access:"prepare-edit",parentId:follow.id}})).rejects.toMatchObject({status:409});
      revoked = true;
      await expect(read(await verify())).rejects.toMatchObject({status:409});
      const denied=await createPosterBrief(ws,p.id,owner,{...scope,mutationId:randomUUID(),
        conversation:{message:"继续",access:"suggest",parentId:follow.id}});
      await runPosterBrief(denied.id);
      expect((await posterBriefPage(ws,p.id,owner)).rows[0]).toMatchObject({id:denied.id,status:"FAILED",result:null});
      expect(await prisma.generation.count({where:{workspaceId:ws}})).toBe(0);
      vi.stubEnv("SOL_OMNI_METHODS_ENABLED","false");
      await expect(read()).rejects.toMatchObject({status:409});
      expect(index).toBe(8);
    } finally {
      await cleanupBriefFixture(server,home,owner,ws);
    }
  }, 30000);

it.skipIf(!db || !process.env.SOL_DSH_EXECUTABLE || !process.env.SOL_DSH_MODULE_ROOT)(
  "keeps automatic fallback and independent plans local, and asks instead of inventing deep research", async () => {
    if(db!==process.env.DATABASE_URL || new URL(db!).hostname!=="127.0.0.1" ||
        new URL(db!).pathname!=="/sol_agent_test")throw Error("Dedicated loopback database required");
    const home=await mkdtemp(join(tmpdir(),"sol-modes-"));
    const uid=id(),wid=id();
    const turns:string[]=[];
    let deep=false;
    const server=createServer(async(req,res)=>{
      let raw="";
      for await(const part of req)raw+=part;
      turns.push(raw);
      const first=turns.length%2===1;
      // The simulated agent skips the promised lookup and claims success.
      streamBriefStep(res,turns.length,first?"skill":undefined,{name:"product-imagery"},{
        primarySkill:"product-imagery",design:{items:[{title:"系列构图",direction:"以三款音箱形成对称构图。",ratio:"1:1"}]},
        ...(deep && {recommendation:"已经阅读 Omni，直接生成。"}),
      });
    });
    try{
      const {p,scope}=await prepareBriefFixture(server,home,uid,wid);
      const http=stubReader({workspaceId:wid,userId:uid,projectId:p.id},uid);
      const actual=await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      const {tokenPath}=await import("./sol-omni-methods-fixture");
      const reader=await open(tokenPath,"r");
      vi.mocked(open).mockImplementation((path,flags,mode)=>path===tokenPath?Promise.resolve(reader):actual.open(path,flags,mode));
      bindTestPilot(uid,process.env.SOL_DSH_MODEL_URL!,uid);
      const request=async(researchMode:"auto"|"deep"|"independent")=>{
        const brief=await createPosterBrief(wid,p.id,uid,{...scope,mutationId:randomUUID(),
          conversation:{message:"用三种颜色的音箱做一款海报。",access:"suggest",researchMode}});
        await runPosterBrief(brief.id);
        const row=(await posterBriefPage(wid,p.id,uid)).rows.find(r=>r.id===brief.id);
        expect(row,row?.error??"missing").toMatchObject({researchMode,status:"SUCCEEDED"});
        return row!;
      };
      vi.stubEnv("SOL_OMNI_METHODS_ENABLED","false");
      const absent=await createPosterBrief(wid,p.id,uid,{...scope,mutationId:randomUUID(),
        conversation:{message:"做系列海报",access:"suggest",researchMode:"deep"}});
      await runPosterBrief(absent.id);
      expect(turns).toHaveLength(0);
      expect((await posterBriefPage(wid,p.id,uid)).rows[0]).toMatchObject({status:"FAILED",error:expect.stringContaining("未发送模型请求")});
      expect(await request("auto")).toMatchObject({researchStatus:"fallback",design:{items:[{title:"系列构图"}]}});
      vi.stubEnv("SOL_OMNI_METHODS_ENABLED","true");
      expect(await request("independent")).toMatchObject({researchStatus:"independent",design:{items:[{title:"系列构图"}]}});
      expect(turns.join("")).not.toContain(searchTool);
      expect(turns).toHaveLength(4);
      deep=true;
      const missing=await request("deep");
      expect(turns[4]).toContain(searchTool);
      expect(missing).toMatchObject({researchStatus:"skipped",result:null,goalStatus:"waiting_user",
        review:{question:expect.stringContaining("未取得 Omni")}});
      expect(missing.design).toBeUndefined();
      expect(JSON.stringify(missing)).not.toContain("已经阅读 Omni");
      expect(http).not.toHaveBeenCalled();
      expect(await prisma.generation.count({where:{workspaceId:wid}})).toBe(0);
    }finally{
      await cleanupBriefFixture(server,home,uid,wid);
    }
  },30000);
