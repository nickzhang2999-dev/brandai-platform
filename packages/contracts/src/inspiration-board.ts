import { z } from 'zod';
import { InspirationCaseCard, InspirationId } from './inspiration';

// Only stable references and personal annotations are stored. Neither the client
// nor a saved board can attest a case is still visible or safe to analyse.
const annotation = z.string().trim().max(200);
export const InspirationBoardReference = z.object({
  libraryId: InspirationId,
  caseId: InspirationId,
  revision: z.number().int().positive().safe(),
  imageId: InspirationId.optional(),
  aspect: z.string().trim().min(1).max(32),
  note: annotation.optional(),
  avoid: annotation.optional(),
}).strict();
export type InspirationBoardReference = z.infer<typeof InspirationBoardReference>;

export const InspirationBoardReferences = z.array(InspirationBoardReference).max(4).refine(
  items => new Set(items.map(i => JSON.stringify([i.libraryId, i.caseId, i.imageId]))).size === items.length,
  '同一案例或图片请只添加一次。',
);
export const InspirationBoardInput = z.object({
  name: z.string().trim().min(1).max(60),
  projectId: InspirationId.nullable(),
  items: InspirationBoardReferences,
}).strict();
export type InspirationBoardInput = z.infer<typeof InspirationBoardInput>;
export const InspirationBoardRevision = z.number().int().min(1).max(2147483646);
export const InspirationBoardUpdate = InspirationBoardInput.extend({ revision: InspirationBoardRevision });
export const InspirationBoardCard = InspirationCaseCard.pick({
  libraryId: true, caseId: true, revision: true, title: true, images: true, analysisAllowed: true,
});
export const InspirationBoard = InspirationBoardUpdate.extend({
  id: InspirationId,
  items: z.array(InspirationBoardReference.extend({card: InspirationBoardCard.nullable()})).max(4),
});
export type InspirationBoard = z.infer<typeof InspirationBoard>;
export const InspirationBoardList = z.object({items: z.array(InspirationBoard)});
export const InspirationBoardResult = z.object({board: InspirationBoard});
const counts = z.record(z.string(), z.number().int().nonnegative());
export const InspirationFacets = z.object({
  kind: counts, industry: counts, medium: counts, task: counts,
  methodsReady: z.boolean(),
  searchMode: z.enum(['keyword-tags', 'hybrid']),
}).strict();
export type InspirationFacets = z.infer<typeof InspirationFacets>;
