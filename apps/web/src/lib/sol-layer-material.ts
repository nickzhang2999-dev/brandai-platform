import type { Prisma } from "@brandai/db";
import type { SolPosterInput } from "@brandai/contracts";
import type { SolDecompositionTarget } from "./sol-decomposition-identity";
import { ApiException } from "./api";

type Scope = {workspaceId:string; projectId:string; userId:string};

export function publicSolLayerTarget(layer:SolDecompositionTarget) {
  const {assetId,assetSha256,shapeId,width,height}=layer;
  return {assetId,assetSha256,shapeId,width,height};
}

/** Recognize only a selected archived layer. Its private bytes never enter the general material catalogue. */
export async function selectedSolLayer(db:Prisma.TransactionClient,scope:Scope,input:SolPosterInput,canvas:string,expected?:SolDecompositionTarget) {
  const {isSolDecompositionShape,resolveSolDecompositionTarget}=await import("./sol-decomposition-target");
  if (!expected && !await isSolDecompositionShape(canvas,input.target.shapeId)) return null;
  const access=input.conversation?.access;
  if (access!=="prepare-edit" && access!=="review")
    throw new ApiException(422,"请选择审阅或修改当前图层。生成整张作品需要选择项目商品或归档成品。");
  const layer=await resolveSolDecompositionTarget(db,scope,input.target,{expected});
  if(!layer) throw new ApiException(409,"选中的图层或它的原始版本已发生变化，请重新选择。");
  return layer;
}

export function solLayerMaterial(layer:SolDecompositionTarget) {
  return {assetId:layer.assetId,fileName:`拆分图层 ${layer.order + 1}`,width:layer.width,height:layer.height,
    generationVersionId:layer.generationVersionId ?? null};
}
