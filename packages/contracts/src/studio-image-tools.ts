import { z } from "zod";
import { NativeProjectQueryInput } from "./native-project";
import { StudioWorkflowTarget } from "./studio-workflow";

export const STUDIO_IMAGE_TOOLS_REVISION = "studio-image-tools-r1";
export const STUDIO_IMAGE_TOOL_MASK_MAX_BYTES = 1024 * 1024;
export const STUDIO_IMAGE_TOOL_MAX_PIXELS = 16_777_216;
const maxDataLength = Math.ceil(STUDIO_IMAGE_TOOL_MASK_MAX_BYTES / 3) * 4 + 64;
export const StudioImageToolMask = z.string().max(maxDataLength).refine(value => {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  const payload = match?.[1];
  if (!payload || payload.length % 4 || (payload.endsWith("==") ? !/[AQgw]==$/.test(payload) : payload.endsWith("=") && !/[AEIMQUYcgkosw048]=$/.test(payload))) return false;
  const size = payload.length / 4 * 3 - (payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0);
  return size > 0 && size <= STUDIO_IMAGE_TOOL_MASK_MAX_BYTES;
}, "A bounded canonical PNG mask is required");
export const StudioImageToolSpec = z.object({
  operation: z.enum(["remove-background", "inpaint"]), mask: StudioImageToolMask.optional(),
  maskEdge: z.literal("soft").optional(),
}).strict().superRefine((value, context) => {
  if (value.maskEdge && value.operation !== "inpaint") context.addIssue({ code: "custom", path: ["maskEdge"], message: "Soft edges require inpainting" });
  if ((value.operation === "inpaint") !== (value.mask !== undefined)) context.addIssue({ code: "custom", path: ["mask"], message: "Only inpainting requires a mask" });
});
// Editorial provenance only. Never pass these IDs or the task's text to a provider.
export const StudioReviewOrigin = z.object({
  taskId: z.string().length(68).regex(/^sco_[a-f0-9]{64}$/),
  revision: z.number().int().min(0).max(2147483646),
  area: z.number().int().min(1).max(7),
}).strict();
export type StudioReviewOrigin = z.infer<typeof StudioReviewOrigin>;
export const StudioImageToolInput = NativeProjectQueryInput.pick({ projectId: true }).extend({
  mutationId: z.string().uuid(), documentRevision: z.number().int().min(0).max(2147483646),
  workflowRevision: z.number().int().min(0).max(2147483646), target: StudioWorkflowTarget,
  operation: z.enum(["remove-background", "inpaint"]), mask: StudioImageToolMask.optional(),
  maskEdge: z.literal("soft").optional(),
  instruction: z.string().trim().min(1).max(4000).optional(),
  decompositionRequestId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  reviewOrigin: StudioReviewOrigin.optional(),
}).strict().superRefine((value, context) => {
  if (value.reviewOrigin && (value.operation !== "inpaint" || value.decompositionRequestId || !value.instruction ||
      value.reviewOrigin.revision !== value.documentRevision))
    context.addIssue({code:"custom",path:["reviewOrigin"],message:"Review repair requires the reviewed revision and explicit masked edit"});
  if (value.maskEdge && value.operation !== "inpaint") context.addIssue({ code: "custom", path: ["maskEdge"], message: "Soft edges require inpainting" });
  if ((value.operation === "inpaint") !== (value.mask !== undefined)) context.addIssue({ code: "custom", path: ["mask"], message: "Only inpainting requires a mask" });
  if (value.decompositionRequestId !== undefined && value.operation !== "inpaint") context.addIssue({ code: "custom", path: ["decompositionRequestId"], message: "Only inpainting may continue a decomposition" });
});
/** Server-verified provenance, persisted with the generation. Never sent to the model. */
export const StudioLayerRepairContext = z.object({
  decompositionRequestId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  sourceShapeId: StudioWorkflowTarget.shape.shapeId,
  assetId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), assetSha256: StudioWorkflowTarget.shape.assetSha256,
  width: z.number().int().positive().max(16384), height: z.number().int().positive().max(16384),
  mode: z.literal("inferred-completion"), independentQuality: z.literal("NOT_REVIEWED"),
}).strict();
const capability = z.object({ available: z.boolean(), reason: z.string().nullable() }).strict();
export const StudioImageToolCapabilities = z.object({ revision: z.literal(STUDIO_IMAGE_TOOLS_REVISION),
  removeBackground: capability, inpaint: capability,
  maskConvention: z.literal("white-edit-black-preserve"), maxMaskBytes: z.literal(STUDIO_IMAGE_TOOL_MASK_MAX_BYTES),
  maxPixels: z.literal(STUDIO_IMAGE_TOOL_MAX_PIXELS),
}).strict();
export type StudioImageToolSpec = z.infer<typeof StudioImageToolSpec>;
export type StudioImageToolInput = z.infer<typeof StudioImageToolInput>;
export type StudioLayerRepairContext = z.infer<typeof StudioLayerRepairContext>;
