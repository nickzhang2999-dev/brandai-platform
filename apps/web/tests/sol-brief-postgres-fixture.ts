// Real poster project, DSH session and provider gateway bound to an ephemeral loopback port.
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import type { Server, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { vi } from "vitest";
import { prisma } from "@brandai/db";

export function streamBriefStep(res: ServerResponse, index: number, tool: string|undefined, args: object, answer: object) {
  const delta = tool ? {role:"assistant",tool_calls:[{id:"call_" + index,index:0,type:"function",
    function:{name:tool,arguments:JSON.stringify(args)}}]} : {role:"assistant",content:JSON.stringify(answer)};
  res.writeHead(200, {"Content-Type":"text/event-stream"});
  for (const choice of [{delta, finish_reason:null}, {delta:{}, finish_reason:tool ? "tool_calls" : "stop"}]) {
    res.write("data: " + JSON.stringify({id:"test",object:"chat.completion.chunk",created:1,
      model:"protocol",choices:[{index:0,...choice}]}) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
}

export async function prepareBriefFixture(server: Server, home: string, owner: string, ws: string) {
  const id = () => "brief" + randomBytes(12).toString("hex");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("loopback fixture unavailable");
  vi.stubEnv("SOL_DSH_HOME", home);
  vi.stubEnv("SOL_DSH_NODE", process.env.SOL_DSH_NODE || process.execPath);
  vi.stubEnv("SOL_DSH_SIDECAR", process.env.SOL_DSH_SIDECAR || fileURLToPath(new URL("../../sol-session/sidecar.mjs", import.meta.url)));
  vi.stubEnv("SOL_DSH_MODEL", "protocol");
  vi.stubEnv("SOL_DSH_MODEL_URL", "http://127.0.0.1:" + addr.port + "/v1");
  vi.stubEnv("SETTINGS_ENC_KEY", "sol-session-postgres-fixture-only");
  vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH", "1");
  await prisma.user.create({data:{id:owner,email:owner+"@example.invalid"}});
  await prisma.brandWorkspace.create({data:{id:ws,ownerId:owner,name:"音箱离线验证"}});
  const expiresAt = new Date(Date.now() + 300000);
  const p=await prisma.project.create({data:{id:id(),workspaceId:ws,name:"DSH简报联调"}});
  const assetId=id(), assetSha256="a".repeat(64), shapeId="shape:speaker", raw="/api/workspaces/"+ws+"/assets/"+assetId+"/raw";
  await prisma.asset.create({data:{id:assetId,workspaceId:ws,category:"PRODUCT",fileName:"音箱.png",url:raw,
    mimeType:"image/png",storageKey:assetId,sizeBytes:100,projectLinks:{create:{projectId:p.id}}}});
  const upload=await prisma.asyncTask.create({data:{workspaceId:ws,kind:"STUDIO_UPLOAD",status:"SUCCEEDED"}});
  await prisma.studioMaterialUpload.create({data:{workspaceId:ws,projectId:p.id,userId:owner,taskId:upload.id,mutationId:randomUUID(),
    assetId,sha256:assetSha256,width:100,height:100,fileName:"音箱.png",mimeType:"image/png",sizeBytes:100,objectKey:assetId,expiresAt}});
  const store={"page:main":{id:"page:main",typeName:"page"},[shapeId]:{id:shapeId,parentId:"page:main",index:"a1",x:0,y:0,rotation:0,type:"c-image",typeName:"shape",props:{url:raw,w:100,h:100}}};
  const canvas="SHAKKERDATA://"+gzipSync(JSON.stringify({tldrawSnapshot:{document:{schema:{},store}}})).toString("base64");
  await prisma.editorDocument.create({data:{workspaceId:ws,projectId:p.id,canvas,checksum:id(),mutationId:randomUUID(),updatedById:owner}});
  const scope={target:{shapeId,assetSha256},documentRevision:1,contextRevision:0};
  return {p,scope};
}

export async function cleanupBriefFixture(server: Server, home: string, owner: string, ws: string) {
  server.close();
  server.closeAllConnections();
  await rm(home,{recursive:true,force:true,maxRetries:3});
  await prisma.solSessionCheckpoint.deleteMany({where:{workspaceId:ws}});
  await prisma.asyncTask.deleteMany({where:{workspaceId:ws}});
  await prisma.solPilotUsage.deleteMany({where:{bindingId:owner}});
  await prisma.brandWorkspace.deleteMany({where:{id:ws}});
  await prisma.user.deleteMany({where:{id:owner}});
}
