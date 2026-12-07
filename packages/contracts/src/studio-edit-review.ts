import { z } from "zod";
import { NativeProjectQueryInput } from "./native-project";
import { StudioWorkflowTarget } from "./studio-workflow";

const id = NativeProjectQueryInput.shape.projectId;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const decision = z.enum(["ACCEPTED", "NEEDS_CHANGES"]);
const revision = z.number().int().nonnegative();
export const StudioEditReviewInput = z.object({
  requestId: id, sourceAssetId: id, sourceSha256: digest, outputSha256: digest, revision, decision,
  reason: z.string().trim().min(1).max(500).optional(),
  sourceVersionId: id.nullable().optional(),
}).strict().refine(input => !input.reason || input.decision === "NEEDS_CHANGES",
  { path: ["reason"], message: "返工原因仅用于需要返工的核对记录。" });
export const StudioReworkReview = z.object({
  requestId: id, versionId: id, outputSha256: digest, revision: z.number().int().positive(),
}).strict();
export const StudioEditReviewView = z.object({
  requestId: id, versionId: id, outputSha256: digest, revision,
  source: z.object({
    assetId: id, sha256: digest, width: z.number().int().positive(), height: z.number().int().positive(),
    shapeId: StudioWorkflowTarget.shape.shapeId.nullable().optional(), versionId: id.nullable().optional(), requestId: id.nullable().optional(),
  }).strict().nullable(),
  decision: decision.nullable(),
  reason: z.string().min(1).max(500).nullable().optional(),
  originBriefId: z.string().regex(/^spb_[a-f0-9]{64}$/).nullable().optional(),
  resumeBriefId: z.string().regex(/^spb_[a-f0-9]{64}$/).nullable().optional(),
  resumeStyleAssetId: id.nullable().optional(),
}).strict();
