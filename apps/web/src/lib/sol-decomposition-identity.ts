import { StudioWorkflowTarget } from "@brandai/contracts";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const sha = StudioWorkflowTarget.shape.assetSha256;
const edge = z.number().int().min(1).max(16384);

/** A server-derived receipt. fileVersion fingerprints the actual archive edition, not a client shape version. */
export const SolDecompositionTarget = z.object({
  decompositionRequestId: id, order: z.number().int().min(0).max(9),
  shapeId: StudioWorkflowTarget.shape.shapeId, assetId: id, assetSha256: sha,
  width: edge, height: edge, sizeBytes: z.number().int().positive().max(32 * 1024 * 1024),
  sourceShapeId: StudioWorkflowTarget.shape.shapeId, sourceAssetId: id, sourceSha256: sha,
  fileVersion: sha, generationVersionId: id.optional(),
}).strict();
export type SolDecompositionTarget = z.infer<typeof SolDecompositionTarget>;

const approval = z.object({ layerTarget:SolDecompositionTarget, pilotBindingId:z.string(),
  withdrawnAt:z.string().optional(), sessionStopped:z.boolean().optional() });
const edited = z.object({editRequestId:z.string()});

/** The worker and publisher must act on the same edit the designer confirmed. */
export function matchesSolLayerApproval(brief:{inputJson:unknown;resultJson:unknown}|null,
  layer:unknown,bindingId:unknown,requestId:string) {
  const saved=approval.safeParse(brief?.inputJson);
  const result=edited.safeParse(brief?.resultJson);
  return saved.success && result.success && !saved.data.withdrawnAt && !saved.data.sessionStopped &&
    saved.data.pilotBindingId===bindingId && result.data.editRequestId===requestId && isDeepStrictEqual(saved.data.layerTarget,layer);
}
