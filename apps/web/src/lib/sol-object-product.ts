import type { Prisma } from "@brandai/db";
import { SolMemoryProduct, type StudioProjectContextSnapshot } from "@brandai/contracts";
import { ApiException } from "./api-exception";
import type { OwnedCanvasDocument } from "./owned-canvas-model";
import { expandSelection, getSceneFlags } from "./owned-canvas-operations";
import { isSolDecompositionItem } from "./sol-decomposition-target";
import { requireTrustedStudioBrandProjectMaterial } from "./studio-brand-materials";
import { lockStudioLayerAsset } from "./studio-decomposition";
import { listStudioProjectMaterials } from "./studio-project-materials";

type Db = Prisma.TransactionClient;
export type SolObjectProductScope = StudioProjectContextSnapshot["facts"] & {
  product: string;
  memoryProduct?: SolMemoryProduct;
};

const sameProduct = (a: SolMemoryProduct, b: SolMemoryProduct) =>
  a.assetId === b.assetId && a.assetSha256 === b.assetSha256;

/** Caller authorizes the editor and loads the requested revision from the server.
 * A frame/group can disqualify a mixed selection but cannot supply a product by itself. */
async function selectedMaterial(db: Db, workspaceId: string, projectId: string,
  doc: OwnedCanvasDocument, selectedIds: readonly string[]) {
  if (!selectedIds.length || doc.warnings.length) return;
  const ids = new Set(selectedIds);
  const selected = doc.items.filter(item => ids.has(item.id));
  const first = selected.find(item => item.kind === "image");
  if (!first || selected.length !== ids.size) return;
  const key = SolMemoryProduct.safeParse({ assetId: first.assetId, assetSha256: first.assetSha256 });
  if (!key.success) return;
  const { assetId, assetSha256 } = key.data;
  const affected = new Set(expandSelection(doc.items, selectedIds));
  const images = doc.items.filter(item => item.kind === "image" && affected.has(item.id));
  const flags = getSceneFlags(doc.items);
  if (images.some(item => item.assetId !== assetId || item.assetSha256 !== assetSha256 ||
    flags.get(item.id)?.hidden || flags.get(item.id)?.locked || isSolDecompositionItem(item))) return;

  const material = await requireTrustedStudioBrandProjectMaterial(db, workspaceId, projectId, assetId, assetSha256)
    .catch(error => {
      if (error instanceof ApiException && [404, 409, 422].includes(error.status)) return null;
      throw error;
    });
  if (!material || images.some(item => item.versionId && item.versionId !== material.generationVersionId)) return;
  // Saved metadata is editable. Require the displayed file to agree with the server's asset.
  if (images.some(item => item.url !== material.url)) {
    if (images.some(item => item.url !== material.url && item.url !== material.imageUrl)) return;
    // Legacy direct storage URLs can be shared by more than one asset.
    const sources = await listStudioProjectMaterials(db, workspaceId, projectId, [material.imageUrl]);
    const candidates = sources.filter(source => source.url === material.imageUrl);
    if (!candidates.length || candidates.some(source => source.assetId !== assetId || source.sha256 !== assetSha256)) return;
  }
  return { memoryProduct: key.data, product: material.fileName };
}

export async function resolveSolObjectProduct(db: Db, workspaceId: string, projectId: string,
  doc: OwnedCanvasDocument, selectedIds: readonly string[], context: StudioProjectContextSnapshot): Promise<SolObjectProductScope> {
  if (context.projectId !== projectId) throw new ApiException(409, "项目资料与当前画布不匹配，请刷新。");
  const selected = await selectedMaterial(db, workspaceId, projectId, doc, selectedIds);
  const products = context.materials.filter(item => item.role === "PRODUCT");
  // Keep the same product gates as the brief. Project copy has no per-product attribution.
  const matched = !!selected && products.length === 1 && sameProduct(products[0]!, selected.memoryProduct);
  const useProjectGoal = matched || products.length === 0;
  return {
    ...(selected ?? { product: "当前设计画布" }),
    goal: useProjectGoal ? context.facts.goal : "",
    audience: useProjectGoal ? context.facts.audience : "",
    visualRequirements: matched ? context.facts.visualRequirements : "",
    approvedCopy: matched ? context.facts.approvedCopy : "",
  };
}

/** Compare the final affected objects, including children moved with a frame.
 * Never reinterpret an image discovered by the agent as part of the user's product selection. */
export function matchesSolObjectImpact(doc: OwnedCanvasDocument, affected: readonly string[],
  product?: SolMemoryProduct, selectedIds?: readonly string[]): boolean {
  if (!product || !affected.length) return true;
  const byId = new Map(doc.items.map(item => [item.id, item]));
  return affected.every(id => {
    const item = byId.get(id);
    if (!item) return false;
    if (item.kind !== "image") return true;
    if (!item.url || item.assetId !== product.assetId || item.assetSha256 !== product.assetSha256 ||
      isSolDecompositionItem(item)) return false;
    if (!selectedIds)
      return /^\/api\/workspaces\/[A-Za-z0-9_-]+\/assets\/([A-Za-z0-9_-]+)\/raw$/.exec(item.url)?.[1] === product.assetId;
    return selectedIds.some(sourceId => {
      const source = byId.get(sourceId);
      return source?.kind === "image" && source.url === item.url && source.versionId === item.versionId &&
        source.assetId === item.assetId && source.assetSha256 === item.assetSha256;
    });
  });
}

/** Revalidate even if the agent never searched memory. The product name and copy were also scoped. */
export async function requireSolObjectProduct(db: Db, workspaceId: string, projectId: string,
  doc: OwnedCanvasDocument, selectedIds: readonly string[], expected?: SolMemoryProduct, lock = false) {
  if (!expected) return;
  if (lock) await lockStudioLayerAsset(db, workspaceId, projectId, expected.assetId);
  const selected = await selectedMaterial(db, workspaceId, projectId, doc, selectedIds);
  if (!selected || !sameProduct(selected.memoryProduct, expected))
    throw new ApiException(409, "画布商品或素材授权已变化，请重新选择并预演。");
}
