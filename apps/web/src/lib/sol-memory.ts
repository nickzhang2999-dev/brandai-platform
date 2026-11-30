import {createHash} from "node:crypto";
import {prisma} from "@brandai/db";
import {z} from "zod";
import {ApiException} from "./api";
import {requireStudioMaterialProject} from "./studio-materials";
import {requireArtifactWrite} from "./studio-generation-artifacts";
import {isDeepFlareV2Enabled} from "./deepflare-v2/feature";

const command=z.discriminatedUnion("action",[
  z.object({action:z.literal("confirm"),mutationId:z.string().uuid(),scope:z.enum(["personal","project"]),
    category:z.enum(["构图","风格","修改偏好","审稿经验"]),note:z.string().trim().min(1).max(240)}).strict(),
  z.object({action:z.literal("withdraw"),id:z.string().regex(/^[0-9a-f]{64}$/)}).strict(),
]);

export async function designMemories(workspaceId:string,projectId:string,userId:string,raw?:unknown) {
  if(!isDeepFlareV2Enabled(workspaceId))throw new ApiException(404,"当前品牌尚未开放 Sol。");
  await requireStudioMaterialProject(workspaceId,userId,projectId,raw!==undefined);
  const visible={workspaceId,withdrawnAt:null,OR:[{projectId},{projectId:null,authorId:userId}]};
  if(raw!==undefined){
    const input=command.parse(raw);
    await prisma.$transaction(async tx=>{
      await requireArtifactWrite(tx,workspaceId,projectId,userId);
      if(input.action==="withdraw"){
        const row=await tx.solDesignMemory.findFirst({where:{workspaceId,authorId:userId,id:input.id,OR:[{projectId},{projectId:null}]}});
        if(!row)throw new ApiException(404,"这条经验不可用。");
        if(!row.withdrawnAt)await tx.solDesignMemory.update({where:{id:row.id},data:{withdrawnAt:new Date(),note:""}});
        return;
      }
      const scopeProject=input.scope==="personal"?null:projectId;
      const id=createHash("sha256").update(JSON.stringify([workspaceId,projectId,userId,input.mutationId])).digest("hex");
      const old=await tx.solDesignMemory.findUnique({where:{id}});
      if(old){
        if(old.withdrawnAt || old.note!==input.note || old.category!==input.category || old.projectId!==scopeProject)
          throw new ApiException(409,"这次确认已处理，请刷新后核对。");
        return;
      }
      const inScope={workspaceId,projectId:scopeProject,withdrawnAt:null,...(!scopeProject && {authorId:userId})};
      if(await tx.solDesignMemory.count({where:inScope})>=32)throw new ApiException(409,"该范围已保存 32 条经验，请先撤回过期内容。");
      await tx.solDesignMemory.create({data:{id,authorId:userId,workspaceId,projectId:scopeProject,category:input.category,note:input.note}});
    });
  }
  const rows=await prisma.solDesignMemory.findMany({where:visible,orderBy:[{createdAt:"desc"},{id:"asc"}],take:64,
    select:{id:true,projectId:true,authorId:true,category:true,note:true}});
  return rows.map(({id,projectId:project,authorId,category,note})=>({id,scope:project?"项目经验":"个人偏好",mine:authorId===userId,category,note}));
}
