import { StudioWorkflowTarget } from "@brandai/contracts";
import { z } from "zod";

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
