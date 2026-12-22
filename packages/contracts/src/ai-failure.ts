import { z } from "zod";

/** Internal AI -> worker failure envelope. Never include provider text or URLs. */
export const AiFailureCode = z.enum([
  "SOURCE_UNAVAILABLE", "PROVIDER_RATE_LIMITED", "PROVIDER_QUOTA_EXHAUSTED", "PROVIDER_AUTH",
  "PROVIDER_REQUEST_REJECTED", "PROVIDER_UNAVAILABLE", "PROVIDER_TIMEOUT",
  "PROVIDER_NETWORK", "PROVIDER_INVALID_RESPONSE", "AI_REQUEST_FAILED",
]);
export const AiFailureCore = z.object({
  code: AiFailureCode,
  stage: z.enum(["source", "provider", "response", "unknown"]),
  upstreamStatus: z.number().int().min(400).max(599).nullable(),
}).strict();
const edge = z.number().int().min(1).max(8192);
export const EditSizeEvidence = z.object({
  inputWidth: edge, inputHeight: edge, requestedWidth: edge.max(3840), requestedHeight: edge.max(3840),
  returnedWidth: edge, returnedHeight: edge,
}).strict();
export const AiFailureResponse = z.object({
  schemaVersion: z.literal(1),
  error: AiFailureCore.extend({
    imageIssue: z.enum(["EDIT_PAYLOAD","EDIT_REMOTE_ONLY","EDIT_IMAGE","EDIT_ASPECT","EDIT_RESOLUTION","EDIT_NO_CHANGE"]).optional(),
    editSize: EditSizeEvidence.optional(),
  }).refine(e=>!e.imageIssue || (e.code==="PROVIDER_INVALID_RESPONSE" && e.stage==="response" && e.upstreamStatus===null))
    .refine(e=>!e.editSize || e.imageIssue==="EDIT_RESOLUTION" || e.imageIssue==="EDIT_ASPECT"),
}).strict();
export type AiFailureInfo = z.infer<typeof AiFailureResponse>["error"];
