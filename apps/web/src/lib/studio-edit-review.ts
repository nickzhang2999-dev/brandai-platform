import { prisma, type Prisma } from "@brandai/db";
import { StudioEditReviewInput, StudioEditReviewView, type SolPosterInput } from "@brandai/contracts";
import { z } from "zod";
import { ApiException } from "./api";
import { StudioEditSourceSnapshot } from "./studio-generation-edit";
import { generatedMaterialWhere, requireArtifactWrite } from "./studio-generation-artifacts";
import { listStudioProjectMaterials } from "./studio-project-materials";
import { requireStudioMaterialProject } from "./studio-materials";

type Db = Prisma.TransactionClient;
type Scope = { workspaceId: string; projectId: string; userId: string };
const storedReview = z.object({
  versionId: z.string(), sourceShapeId: z.string(), sourceRequestId: z.string().nullable(), input: StudioEditReviewInput,
}).strict();
const originInput = z.object({
  session: z.object({ id: z.string() }), sessionStopped: z.boolean().optional(), withdrawnAt: z.string().optional(),
});
const originId = z.string().regex(/^spb_[a-f0-9]{64}$/);
const staleReview = () => new ApiException(409, "返工决定、原稿或原会话已变化，请重新打开核对记录。");

async function readSource(db: Db, scope: Scope, raw: unknown) {
  const snapshot = StudioEditSourceSnapshot.safeParse(raw);
  if (!snapshot.success) return null;
  const { workspaceId, projectId, userId } = scope;
  const { assetId, sha256, width, height, shapeId, versionId, outputId, sourceGenerationId } = snapshot.data;
  const url = `/api/workspaces/${workspaceId}/assets/${assetId}/raw`;
  const materials = await listStudioProjectMaterials(db, workspaceId, projectId, [url], sha256);
  if (!materials.some(r => r.assetId === assetId && r.width === width && r.height === height)) return null;
  let requestId = null;
  if (versionId) {
    const original = await db.studioGeneratedMaterial.findFirst({ where: {
      workspaceId, versionId, outputId, assetId, sha256, width, height, status: "SUCCEEDED",
      asset: { workspaceId, generationVersionId: versionId },
      request: { workspaceId, status: "SUCCEEDED", generationId: sourceGenerationId },
      output: { workspaceId }, version: { generationId: sourceGenerationId },
    }, select: { projectId: true, userId: true, requestId: true,
      request: { select: { projectId: true, userId: true } }, output: { select: { requestId: true, projectId: true } } } });
    if (!original || original.output.requestId !== original.requestId || original.request.projectId !== original.projectId ||
        original.output.projectId !== original.projectId || original.request.userId !== original.userId) return null;
    // Sharing the source image does not share another project's or designer's work order.
    if (original.projectId === projectId && original.userId === userId) requestId = original.requestId;
  }
  return { assetId, sha256, width, height, shapeId, versionId: versionId ?? null, requestId };
}

async function readReview(db: Db, scope: Scope, versionId: string) {
  const { workspaceId, projectId, userId } = scope;
  const row = await db.studioGeneratedMaterial.findFirst({
    where: { ...generatedMaterialWhere(workspaceId, projectId), userId, versionId },
    select: { outputId: true, sha256: true, editReview: true, editReviewRevision: true,
      request: { select: { id: true, userId: true, generationId: true, jobData: true, status: true } },
      output: { select: { requestId: true } }, version: { select: { generationId: true } },
      asset: { select: { generationVersionId: true } } },
  });
  if (!row || !row.sha256 || row.request.userId !== userId || row.request.status !== "SUCCEEDED"
    || row.request.id !== row.output.requestId || row.asset?.generationVersionId !== versionId
    || row.version?.generationId !== row.request.generationId) throw new ApiException(404, "这份修改稿不可用。");
  const job = row.request.jobData as { studioEdit?: unknown; solKnowledgeBriefId?: unknown } | null;
  const source = await readSource(db, scope, job?.studioEdit);
  const stored = storedReview.safeParse(row.editReview);
  const previous = stored.success
    ? (source && stored.data.versionId === versionId && stored.data.sourceShapeId === source.shapeId &&
      stored.data.sourceRequestId === source.requestId ? stored.data.input : null)
    : StudioEditReviewInput.safeParse(row.editReview).data;
  const current = previous && source && previous.requestId === row.request.id && previous.outputSha256 === row.sha256 &&
    previous.sourceAssetId === source.assetId && previous.sourceSha256 === source.sha256 &&
    (previous.sourceVersionId === undefined || previous.sourceVersionId === source.versionId) ? previous : null;
  const candidate = originId.safeParse(job?.solKnowledgeBriefId);
  const origin = candidate.success && source ? await db.asyncTask.findFirst({ where: {
    id: candidate.data, kind: "SOL_POSTER_BRIEF_V1", workspaceId, refId: projectId, status: "SUCCEEDED",
    inputJson: { path: ["userId"], equals: userId }, resultJson: { path: ["editRequestId"], equals: row.request.id },
  }, select: { id: true, inputJson: true } }) : null;
  const parent = originInput.safeParse(origin?.inputJson);
  const canResume = parent.success && !parent.data.sessionStopped && !parent.data.withdrawnAt;
  return {
    outputId: row.outputId, originSession: canResume ? parent.data.session.id : null,
    view: {
      requestId: row.request.id, versionId, outputSha256: row.sha256, revision: row.editReviewRevision,
      source, decision: current?.decision ?? null, reason: current?.reason ?? null, originBriefId: canResume ? origin!.id : null,
    },
  };
}

// The human decision belongs to this exact before/after pair. No review edit submits a generation request.
export async function studioEditReview(workspaceId: string, projectId: string, userId: string, versionId: string, update?: unknown) {
  const input = update === undefined ? null : StudioEditReviewInput.parse(update);
  await requireStudioMaterialProject(workspaceId, userId, projectId, !!input);
  return prisma.$transaction(async db => {
    if (input) await requireArtifactWrite(db, workspaceId, projectId, userId);
    const { outputId, view, originSession } = await readReview(db, { workspaceId, projectId, userId }, versionId);
    if (input) {
      const { source } = view;
      if (!source || input.requestId !== view.requestId || input.outputSha256 !== view.outputSha256
        || input.sourceAssetId !== source.assetId || input.sourceSha256 !== source.sha256
        || (input.sourceVersionId !== undefined && input.sourceVersionId !== source.versionId))
        throw new ApiException(409, "图片版本或访问权限已变化，请重新打开对照。");
      const conflict = () => new ApiException(409, "这份核对记录已更新，请重新读取后确认。");
      if (input.revision !== view.revision) throw conflict();
      // A client repeating the current decision must not erase a saved note or open a second rework slot.
      if (view.decision !== input.decision || (input.reason !== undefined && input.reason !== view.reason)) {
        const saved = await db.studioGeneratedMaterial.updateMany({
          where: { outputId, versionId, sha256: input.outputSha256, editReviewRevision: input.revision },
          data: { editReview: { versionId, sourceShapeId: source.shapeId, sourceRequestId: source.requestId,
            input: { ...input, sourceVersionId: source.versionId } }, editReviewRevision: { increment: 1 } },
        });
        if (!saved.count) throw conflict();
        view.revision = input.revision + 1;
        view.decision = input.decision;
        view.reason = input.reason ?? null;
      }
    }
    let resumeBriefId = null, resumeStyleAssetId = null;
    if (view.decision === "NEEDS_CHANGES" && view.reason && originSession) {
      const latest = await db.asyncTask.findFirst({ where: { kind: "SOL_POSTER_BRIEF_V1", workspaceId, refId: projectId, AND: [
        { inputJson: { path: ["userId"], equals: userId } },
        { inputJson: { path: ["session","id"], equals: originSession } },
      ] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, status: true, inputJson: true } });
      const state = latest?.inputJson as Prisma.JsonObject | null;
      const session = state?.session as Prisma.JsonObject | null;
      if (latest && state && !state.withdrawnAt && !state.sessionStopped && (latest.status === "SUCCEEDED" ||
          (latest.status === "FAILED" && session?.resume === true))) {
        resumeBriefId = latest.id;
        const turn = state.input as Prisma.JsonObject | null;
        if (typeof turn?.styleAssetId === "string") resumeStyleAssetId = turn.styleAssetId;
      }
    }
    return StudioEditReviewView.parse({ ...view, resumeBriefId, resumeStyleAssetId });
  });
}

export async function resolveReworkSession(db: Db, scope: Scope, input: SolPosterInput, assetId: string) {
  const link = input.reworkReview;
  if (!link || input.conversation?.access !== "prepare-edit" || !input.conversation.parentId) throw staleReview();
  // Hold the designer's decision stable until this submission or confirmation commits.
  await db.$queryRaw`SELECT "outputId" FROM "StudioGeneratedMaterial" WHERE "workspaceId"=${scope.workspaceId}
    AND "projectId"=${scope.projectId} AND "userId"=${scope.userId} AND "versionId"=${link.versionId} FOR SHARE`;
  const { view, originSession } = await readReview(db, scope, link.versionId);
  if (view.requestId !== link.requestId || view.outputSha256 !== link.outputSha256 || view.revision !== link.revision ||
      view.decision !== "NEEDS_CHANGES" || !view.reason || !input.conversation.message.includes(view.reason) ||
      !originSession || !view.source || view.source.assetId !== assetId ||
      view.source.sha256 !== input.target.assetSha256 || view.source.shapeId !== input.target.shapeId) throw staleReview();
  return originSession;
}

export async function requireCurrentRework(db: Db, scope: Scope, input: SolPosterInput, assetId: string, sessionId?: string) {
  if (!sessionId || await resolveReworkSession(db, scope, input, assetId) !== sessionId) throw staleReview();
}
