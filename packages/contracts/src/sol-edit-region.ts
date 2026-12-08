import { z } from "zod";

export const SolEditScope = z.object({
  change:z.string().trim().min(1).max(600), preserve:z.string().trim().min(1).max(240),
}).strict();
export type SolEditScope = z.infer<typeof SolEditScope>;

// Coordinates are normalized against the complete, unrotated source image.
const coordinate=z.number().int().min(0).max(1000);
const polygon=z.array(z.tuple([coordinate,coordinate])).min(3).max(24);
export const SolEditRegion = z.discriminatedUnion("status",[
  z.object({status:z.literal("located"),editable:z.array(polygon).min(1).max(5),
    protected:z.array(polygon).min(1).max(8),description:z.string().trim().min(1).max(240)}).strict(),
  z.object({status:z.literal("uncertain"),reason:z.string().trim().min(1).max(240)}).strict(),
]);
export const SolVisualEditRegion = z.object({
  outputSha256:z.string().regex(/^[a-f0-9]{64}$/),region:SolEditRegion,
}).strict();

export const SolEditRegionSummary = z.discriminatedUnion("status",[
  z.object({status:z.literal("located"),description:z.string(),editablePixels:z.number().int().positive(),protectedPixels:z.number().int().positive()}),
  z.object({status:z.literal("uncertain"),reason:z.string()}),
]);
