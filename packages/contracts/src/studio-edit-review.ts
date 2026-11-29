import { z } from "zod";
import { NativeProjectQueryInput } from "./native-project";

const id = NativeProjectQueryInput.shape.projectId;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const decision = z.enum(["ACCEPTED", "NEEDS_CHANGES"]);
const revision = z.number().int().nonnegative();
export const StudioEditReviewInput = z.object({
  requestId: id, sourceAssetId: id, sourceSha256: digest, outputSha256: digest, revision, decision,
}).strict();
export const StudioEditReviewView = z.object({
  requestId: id, versionId: id, outputSha256: digest, revision,
  source: z.object({ assetId: id, sha256: digest, width: z.number().int().positive(), height: z.number().int().positive() }).strict().nullable(),
  decision: decision.nullable(),
}).strict();
