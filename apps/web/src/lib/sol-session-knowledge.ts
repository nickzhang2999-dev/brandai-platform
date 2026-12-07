import { prisma, type Prisma } from "@brandai/db";
import { SolMemoryProduct,SolPosterReceipt,SolReferenceKey } from "@brandai/contracts";
import { z } from "zod";
import { ApiException } from "./api-exception";
import { designMemoryScopeVersion, requireBriefMemoryScope, searchConfirmedDesignMemories } from "./sol-memory";
import { liveSourceCards, sameSource } from "./sol-poster-references";
import { SolDecompositionTarget } from "./sol-decomposition-identity";

export const sessionKnowledge=z.object({
  memoryProduct:SolMemoryProduct.optional(),
  memoryScopeVersion:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  memoryEvidence:SolPosterReceipt.shape.memoryEvidence,
  seenReferences:z.array(SolReferenceKey).max(160).optional(),
  seenLayers:z.array(SolDecompositionTarget).max(8).optional(),
});
type Knowledge=z.infer<typeof sessionKnowledge>;

export async function sessionLayerSourcesCurrent(db:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,layers:Knowledge["seenLayers"]) {
  if (!layers?.length) return true;
  const {inspectSolDecompositionArchive}=await import("./sol-decomposition-target");
  try {
    for (const layer of layers) await inspectSolDecompositionArchive(db,{workspaceId,projectId,userId},layer);
    return true;
  } catch (error) {
    if (error instanceof ApiException && [403,404,409,422].includes(error.status)) return false;
    throw error;
  }
}

export async function sessionKnowledgeCurrent(db:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,state:Knowledge) {
  if(state.memoryScopeVersion && state.memoryScopeVersion!==await designMemoryScopeVersion(db,workspaceId,projectId,userId,state.memoryProduct))return false;
  return await sessionLayerSourcesCurrent(db,workspaceId,projectId,userId,state.seenLayers) && await referencesCurrent(db,workspaceId,projectId,state.seenReferences);
}

export async function referencesCurrent(db:Prisma.TransactionClient,workspaceId:string,projectId:string,keys:Knowledge["seenReferences"]) {
  return !keys?.length || (await liveSourceCards(db,workspaceId,projectId,keys)).length===keys.length;
}

export async function requireSessionKnowledge(db:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,raw:unknown, checkComparisonHistory = true) {
  const state=sessionKnowledge.parse(raw);
  await requireBriefMemoryScope(db,workspaceId,projectId,userId,state);
  if(!await sessionLayerSourcesCurrent(db,workspaceId,projectId,userId,state.seenLayers))
    throw new ApiException(409,"本次对话引用的图层已撤回或访问权限已变化，请重新选择。");
  if(!await referencesCurrent(db,workspaceId,projectId,state.seenReferences))
    throw new ApiException(409,"参考来源已更新或撤回，请重新确认简报。");
  if (checkComparisonHistory && raw && typeof raw === "object" && ("confirmedComparison" in raw || "comparisonParents" in raw)) {
    const {requireStoredComparisonHistory} = await import("./sol-comparison-receipt");
    await requireStoredComparisonHistory(db, workspaceId, projectId, userId, raw);
  }
}

/** Save the scope the model saw, without copying notes or case bodies into the task log. */
export function sessionKnowledgeTools(taskId:string,workspaceId:string,projectId:string,userId:string,raw:unknown,
  userRequest:string,validateTask:()=>Promise<void>) {
  let state=sessionKnowledge.parse(raw);
  async function persist(next:Knowledge) {
    const data=JSON.stringify(next);
    const updated=await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"="inputJson" || ${data}::jsonb
      WHERE id=${taskId} AND "workspaceId"=${workspaceId} AND status='RUNNING' AND "expiresAt">timezone('UTC',CURRENT_TIMESTAMP)`;
    if(updated!==1)throw new ApiException(409,"本轮已结束，资料未交给会话。");
    state=next;
  }
  return {
    async check() {
      await requireSessionKnowledge(prisma,workspaceId,projectId,userId,state);
    },
    async rememberReferences(keys:SolReferenceKey[]) {
      const seen=[...(state.seenReferences??[])];
      for(const key of keys)if(!seen.some(existing=>sameSource(existing,key)))seen.push(key);
      if(seen.length>160)throw new ApiException(409,"本会话的参考资料已满，请开始新需求。");
      if(seen.length!==(state.seenReferences?.length??0))await persist({...state,seenReferences:seen});
    },
    async recall(args:unknown) {
      await validateTask();
      const out=await searchConfirmedDesignMemories(workspaceId,projectId,userId,args,
        {userRequest,expectedScopeVersion:state.memoryScopeVersion},state.memoryProduct);
      if(!out.matches.length && !out.conflicts.length)return out;
      const refs=new Map((state.memoryEvidence??[]).map(item=>[item.id,item]));
      for(const {id,version,scope,source,category,confirmedAt} of out.matches)refs.set(id,{id,version,scope,source,category,confirmedAt});
      if(refs.size>12)return {status:"limit"};
      await persist({...state,memoryScopeVersion:out.scopeVersion,memoryEvidence:[...refs.values()]});
      await validateTask();
      return out;
    },
  };
}
