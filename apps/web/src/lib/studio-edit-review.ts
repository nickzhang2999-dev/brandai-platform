import { prisma } from "@brandai/db";
import { StudioEditReviewInput, StudioEditReviewView } from "@brandai/contracts";
import { ApiException } from "./api";
import { StudioEditSourceSnapshot } from "./studio-generation-edit";
import { generatedMaterialWhere, requireArtifactWrite } from "./studio-generation-artifacts";
import { listStudioProjectMaterials } from "./studio-project-materials";
import { requireStudioMaterialProject } from "./studio-materials";

// This is a designer's comparison of two specific images. Brand checks and
// formal approval for publication have separate decisions and permissions.
export async function studioEditReview(workspaceId: string, projectId: string, userId: string, versionId: string, update?: unknown) {
  const input = update === undefined ? null : StudioEditReviewInput.parse(update);
  await requireStudioMaterialProject(workspaceId, userId, projectId, !!input);
  return prisma.$transaction(async db => {
    if (input) await requireArtifactWrite(db, workspaceId, projectId, userId);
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
    const snapshot = StudioEditSourceSnapshot.safeParse((row.request.jobData as { studioEdit?: unknown } | null)?.studioEdit);
    let source = null;
    if (snapshot.success) {
      const { assetId, sha256, width, height, versionId: sourceVersion } = snapshot.data;
      const url = `/api/workspaces/${workspaceId}/assets/${assetId}/raw`;
      const matches = await listStudioProjectMaterials(db, workspaceId, projectId, [url], sha256);
      if (matches.some(r => r.assetId === assetId && r.width === width && r.height === height)
        && (!sourceVersion || await db.asset.count({ where: { id: assetId, workspaceId, generationVersionId: sourceVersion } }))) {
        source = { assetId, sha256, width, height };
      }
    }
    let revision = row.editReviewRevision;
    const previous = StudioEditReviewInput.safeParse(row.editReview);
    let decision = source && previous.success && previous.data.outputSha256 === row.sha256
      && previous.data.sourceSha256 === source.sha256 && previous.data.sourceAssetId === source.assetId
      && previous.data.requestId === row.request.id ? previous.data.decision : null;
    if (input) {
      if (!source || input.requestId !== row.request.id || input.outputSha256 !== row.sha256
        || input.sourceAssetId !== source.assetId || input.sourceSha256 !== source.sha256)
        throw new ApiException(409, "图片版本或访问权限已变化，请重新打开对照。");
      const saved = await db.studioGeneratedMaterial.updateMany({
        where: { outputId: row.outputId, versionId, sha256: input.outputSha256, editReviewRevision: input.revision },
        data: { editReview: input, editReviewRevision: { increment: 1 } },
      });
      if (!saved.count) throw new ApiException(409, "这份核对记录已更新，请重新读取后确认。");
      revision = input.revision + 1;
      decision = input.decision;
    }
    return StudioEditReviewView.parse({ requestId: row.request.id, versionId, outputSha256: row.sha256, revision, source, decision });
  });
}
