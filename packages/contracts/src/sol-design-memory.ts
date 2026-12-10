import { z } from "zod";
import { StudioProjectContextMaterial } from "./studio-project-context";

const memoryId = z.string().regex(/^[a-f0-9]{64}$/);
const layoutSide = z.enum(["left", "right"]).optional();
const note = z.string().trim().min(1).max(240);
export const SolMemoryCategory = z.enum(["构图", "风格", "修改偏好", "审稿经验"]);
export type SolMemoryCategory = z.infer<typeof SolMemoryCategory>;
export const SolMemoryProduct = StudioProjectContextMaterial.pick({ assetId: true, assetSha256: true });
export type SolMemoryProduct = z.infer<typeof SolMemoryProduct>;

export const SolMemoryCommand = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("confirm"), mutationId: z.string().uuid(), scope: z.enum(["personal", "project", "product"]),
    category: SolMemoryCategory, note, layoutSide,
  }).strict(),
  z.object({
    action: z.literal("revise"), mutationId: z.string().uuid(), id: memoryId,
    expectedVersion: z.number().int().positive(), category: SolMemoryCategory, note, layoutSide,
  }).strict(),
  z.object({ action: z.literal("withdraw"), id: memoryId }).strict(),
]);

export const SolMemorySearch = z.object({
  query: z.string().trim().max(600),
  category: SolMemoryCategory.optional(),
}).strict().refine(value => !!value.query || !!value.category, { message: "请提供设计主题或经验类别。" });

/** A human confirmation is an optional design reference. It grants no tool or brand permissions. */
export const SolMemoryEntry = z.object({
  id: memoryId, version: z.number().int().positive(), previousId: memoryId.nullable(),
  scope: z.enum(["项目经验", "个人偏好", "商品经验"]), mine: z.boolean(), category: SolMemoryCategory,
  note, layoutSide, source: z.string(), confirmedAt: z.string().datetime(),
});
export type SolMemoryEntry = z.infer<typeof SolMemoryEntry>;
