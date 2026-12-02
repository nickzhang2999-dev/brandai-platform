import { SolEditComparison, SolReview } from "@brandai/contracts";
import type { Prisma } from "@brandai/db";
import { z } from "zod";
import { ApiException } from "./api";
import { assertSolEditComparisonCurrent } from "./sol-edit-comparison";
import { SOL_TASK_KIND } from "./sol-agent-work";

// Store a confirmed visual observation independently of the following text turn.
// References to prior comparisons carry no source image, URL or model credential.
export const confirmedComparison = z.object({
  comparison: SolEditComparison, planHash: z.string().regex(/^[a-f0-9]{64}$/),
  evidence: SolReview.shape.evidence,
}).strict();
export type ConfirmedComparison = z.infer<typeof confirmedComparison>;
export const comparisonParents = z.array(z.string().regex(/^spb_[0-9a-f]{64}$/)).max(2);

const sourceTurn = z.object({
  userId: z.string(), pilotBindingId: z.string().optional(), assetId: z.string(),
  input: z.object({conversation: z.object({compareEditFor: z.string().optional()}).optional()}),
  withdrawnAt: z.string().optional(), sessionStopped: z.boolean().optional(),
  confirmedComparison: confirmedComparison.optional(), comparisonParents: comparisonParents.optional(),
});
type SourceTurn = z.infer<typeof sourceTurn>;
type Db = Prisma.TransactionClient;

async function requireSavedPair(db: Db, workspaceId: string, projectId: string, userId: string, turn: SourceTurn) {
  const pair = turn.confirmedComparison;
  const origin = turn.input.conversation?.compareEditFor;
  if (!pair || !origin || turn.userId !== userId || !turn.pilotBindingId || turn.withdrawnAt || turn.sessionStopped)
    throw new ApiException(409, "原对照记录已失效。");
  await assertSolEditComparisonCurrent(db, {workspaceId, userId, bindingId: turn.pilotBindingId},
    projectId, origin, turn.assetId, pair.comparison, pair.planHash);
}

export async function requireComparisonHistory(db: Db, workspaceId: string, projectId: string, userId: string,
  parents: string[] | undefined, current?: SourceTurn) {
  if (current?.confirmedComparison) await requireSavedPair(db, workspaceId, projectId, userId, current);
  if (!parents?.length) return;
  const rows = await db.asyncTask.findMany({where: {
    id: {in: parents}, kind: SOL_TASK_KIND, workspaceId, refId: projectId,
    inputJson: {path: ["userId"], equals: userId},
  }, select: {inputJson: true}});
  if (rows.length !== parents.length) throw new ApiException(409, "会话引用的原对照记录已不可用。");
  for (const row of rows) await requireSavedPair(db, workspaceId, projectId, userId, sourceTurn.parse(row.inputJson));
}

export async function requireStoredComparisonHistory(db: Db, workspaceId: string, projectId: string, userId: string, raw: unknown) {
  const stored = sourceTurn.parse(raw);
  await requireComparisonHistory(db, workspaceId, projectId, userId, stored.comparisonParents, stored);
}

export function comparisonReview(pair: ConfirmedComparison, advice: z.infer<typeof SolReview> | undefined, status: string) {
  const {comparison, evidence} = pair;
  return SolReview.parse({...advice, comparison, evidence, editInstruction: null,
    versionId: comparison.outputVersionId, checkedHash: comparison.outputSha256,
    recommendation: advice?.recommendation ?? (status === "FAILED"
      ? "两版图片的视觉对照已保存。本轮未取得完整的后续设计建议。"
      : "两版图片的视觉对照已保存。")});
}
