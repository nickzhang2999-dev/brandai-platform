import { prisma, type Prisma } from "@brandai/db";
import { SolInspirationReferences,SolResearchId,SolMemoryProduct,SolPosterReceipt,SolReferenceKey } from "@brandai/contracts";
import { z } from "zod";
import { ApiException } from "./api-exception";
import { designMemoryScopeVersion, requireBriefMemoryScope, searchConfirmedDesignMemories } from "./sol-memory";
import { liveSourceCards, sameSource } from "./sol-poster-references";
import { OmniMethodKey, omniMethodKeysBound, recheckOmniMethods } from "./sol-omni-methods";
import { SolDecompositionTarget } from "./sol-decomposition-identity";
import { currentInspiration, inspirationUnavailable } from "./sol-inspiration-context";
import { readOmniPolicy } from "./omni-policy";
import { allowsMethodPlanning } from "./sol-method-research";

export const sessionKnowledge=z.object({
  memoryProduct:SolMemoryProduct.optional(),
  memoryScopeVersion:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  memoryEvidence:SolPosterReceipt.shape.memoryEvidence,
  seenMethods:z.array(OmniMethodKey).min(1).max(24).optional(),
  seenInspiration:SolInspirationReferences.optional(),
  seenResearchId:SolResearchId.optional(),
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
  if(state.seenInspiration && !await currentInspiration(workspaceId,userId,state.seenInspiration,state.seenResearchId))return false;
  if(state.seenMethods && (!omniMethodKeysBound({workspaceId,projectId,userId},state.seenMethods) ||
    !allowsMethodPlanning(await readOmniPolicy(db))))return false;
  if(state.memoryScopeVersion && state.memoryScopeVersion!==await designMemoryScopeVersion(db,workspaceId,projectId,userId,state.memoryProduct))return false;
  return await sessionLayerSourcesCurrent(db,workspaceId,projectId,userId,state.seenLayers) && await referencesCurrent(db,workspaceId,projectId,state.seenReferences);
}

export async function referencesCurrent(db:Prisma.TransactionClient,workspaceId:string,projectId:string,keys:Knowledge["seenReferences"]) {
  return !keys?.length || (await liveSourceCards(db,workspaceId,projectId,keys)).length===keys.length;
}

export async function requireSessionKnowledge(db:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,raw:unknown, checkComparisonHistory = true) {
  // The preview reader is licensed for text only. Every execution path (including
  // canvas continuations and old approval commands) fails closed on this context.
  const state=sessionKnowledge.parse(raw);
  if (state.seenInspiration) throw new ApiException(409,inspirationUnavailable);
  if (state.seenMethods)
    throw new ApiException(409,"本轮 Omni 方法仅供文字研究，请另开新需求准备作品。");
  await requireTextKnowledge(db,workspaceId,projectId,userId,raw,checkComparisonHistory);
}

export const methodUnavailable = "本轮 Omni 方法已变化或暂时无法核验。请开始新需求，重新查找。";

// Local checks only. The planning Worker also re-reads dependencies before
// restoring the checkpoint and before committing a new text-only response.
export async function requireTextKnowledge(db:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,raw:unknown,checkComparisonHistory=true) {
  const state=sessionKnowledge.parse(raw);
  if(state.seenMethods && (!omniMethodKeysBound({workspaceId,projectId,userId},state.seenMethods) ||
    !allowsMethodPlanning(await readOmniPolicy(db))))
    throw new ApiException(409,methodUnavailable);
  await requireBriefMemoryScope(db,workspaceId,projectId,userId,state);
  if(!await sessionLayerSourcesCurrent(db,workspaceId,projectId,userId,state.seenLayers))
    throw new ApiException(409,"本次对话引用的图层已撤回或访问权限已变化，请重新选择。");
  if(!await referencesCurrent(db,workspaceId,projectId,state.seenReferences))
    throw new ApiException(409,"参考来源已更新或撤回，请重新确认简报。");
  if (checkComparisonHistory && raw && typeof raw === "object" && ("confirmedComparison" in raw || "comparisonParents" in raw)) {
    const {requireStoredComparisonHistory} = await import("./sol-comparison-receipt");
    await requireStoredComparisonHistory(db, workspaceId, projectId, userId, raw);
  }
  if(state.seenInspiration){
    const checked=await currentInspiration(workspaceId,userId,state.seenInspiration,state.seenResearchId,db);
    if(!checked)throw new ApiException(409,inspirationUnavailable);
    return checked;
  }
}

/** Save the scope the model saw, without copying notes or case bodies into the task log. */
export function sessionKnowledgeTools(taskId:string,workspaceId:string,projectId:string,userId:string,raw:unknown,
  userRequest:string,validateTask:()=>Promise<void>) {
  let state=sessionKnowledge.parse(raw);
  async function persist(next:Partial<Knowledge>) {
    const data=JSON.stringify(next);
    const updated=await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"="inputJson" || ${data}::jsonb
      WHERE id=${taskId} AND "workspaceId"=${workspaceId} AND status='RUNNING' AND "expiresAt">timezone('UTC',CURRENT_TIMESTAMP)`;
    if(updated!==1)throw new ApiException(409,"本轮已结束，资料未交给会话。");
    state={...state,...next};
  }
  return {
    async check() {
      return requireTextKnowledge(prisma,workspaceId,projectId,userId,state);
    },
    get methods(){return state.seenMethods;},
    async verifyMethods(signal:AbortSignal,deadline:number) {
      const keys=state.seenMethods;
      if(keys && !await recheckOmniMethods({workspaceId,projectId,userId},keys,{signal,deadline,validateTask}))
        throw new ApiException(409,methodUnavailable);
    },
    async rememberMethods(keys:OmniMethodKey[]) {
      const byId=new Map(state.seenMethods?.map(key=>[key.methodId,key]));
      for(const key of keys) {
        const old=byId.get(key.methodId);
        if(old && (old.bindingHash!==key.bindingHash || old.version!==key.version ||
          old.validation!==key.validation || old.searchHash!==key.searchHash ||
          (old.detailHash && key.detailHash && old.detailHash!==key.detailHash)))
          throw new ApiException(409,methodUnavailable);
        // A fresh read can upgrade a legacy key without losing its original version checks.
        if(!old?.detailHash || (!old.observationHashes && key.observationHashes)) byId.set(key.methodId,key);
      }
      const seenMethods=[...byId.values()];
      if(!seenMethods.length || seenMethods.length>24 || !omniMethodKeysBound({workspaceId,projectId,userId},seenMethods))
        throw new ApiException(409,methodUnavailable);
      await persist({seenMethods});
    },
    async rememberReferences(keys:SolReferenceKey[]) {
      const seen=[...(state.seenReferences??[])];
      for(const key of keys)if(!seen.some(existing=>sameSource(existing,key)))seen.push(key);
      if(seen.length>160)throw new ApiException(409,"本会话的参考资料已满，请开始新需求。");
      if(seen.length!==(state.seenReferences?.length??0))await persist({seenReferences:seen});
    },
    async recall(args:unknown) {
      await validateTask();
      const out=await searchConfirmedDesignMemories(workspaceId,projectId,userId,args,
        {userRequest,expectedScopeVersion:state.memoryScopeVersion},state.memoryProduct);
      if(!out.matches.length && !out.conflicts.length)return out;
      const refs=new Map((state.memoryEvidence??[]).map(item=>[item.id,item]));
      for(const {id,version,scope,source,category,confirmedAt} of out.matches)refs.set(id,{id,version,scope,source,category,confirmedAt});
      if(refs.size>12)return {status:"limit"};
      await persist({memoryScopeVersion:out.scopeVersion,memoryEvidence:[...refs.values()]});
      await validateTask();
      return out;
    },
  };
}
