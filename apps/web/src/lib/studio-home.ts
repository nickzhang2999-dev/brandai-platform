import { createHash } from "node:crypto";
import { WorkbenchHomeQuery, WorkbenchHomeReceipt, WorkbenchHomeRelease } from "@brandai/contracts";
import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api";
import { requireWorkspaceRole } from "./workspace";
import { readStudioGenerationResults, requireArtifactWrite } from "./studio-generation-artifacts";

type Db = Prisma.TransactionClient;
export const homeCreationKey = (workspaceId: string, userId: string, requestId: string) =>
  createHash("sha256").update(JSON.stringify([workspaceId, userId, requestId])).digest("hex");

// The conversation insert runs at SERIALIZABLE. A locked read forces a retry
// if release committed after that transaction took its snapshot.
export async function requireOpenHome(tx: Db, workspaceId: string, userId: string, projectId: string, requestId: string) {
  const key = homeCreationKey(workspaceId, userId, requestId);
  const [state] = await tx.$queryRaw<Array<{ homeReleasedAt: Date | null }>>`SELECT "homeReleasedAt" FROM "WorkbenchProjectState"
    WHERE "workspaceId" = ${workspaceId} AND "projectId" = ${projectId} AND "creationKey" = ${key} FOR UPDATE`;
  if (!state || state.homeReleasedAt) throw new ApiException(409, "这次首页提交已结束或不属于当前项目，请返回首页核对草稿。");
}

// Look up the original click directly, independent of history pagination.
// Do not call conversation recovery here: it can enqueue or update records.
async function homeReceipt(db: Db, workspaceId: string, userId: string, requestId: string) {
  const state = await db.workbenchProjectState.findUnique({
    where: { creationKey: homeCreationKey(workspaceId, userId, requestId), workspaceId, project: { workspaceId } },
    select: { projectId: true, creationChecksum: true, homeReleasedAt: true },
  });
  if (!state?.creationChecksum) throw new ApiException(404, "未找到对应的项目回执，请核对当前账号和品牌。");
  const { projectId } = state, scope = { workspaceId, userId, projectId };
  const result = (status: typeof WorkbenchHomeReceipt._type.status) =>
    WorkbenchHomeReceipt.parse({ requestId, projectId, checksum: state.creationChecksum, status });
  const message = await db.studioConversationMessage.findFirst({
    where: { mutationId: requestId, conversation: scope },
    select: { status: true, generationRequestId: true, input: true, intent: true, expiresAt: true, intentModelStartedAt: true },
  });
  const generation = await db.studioGenerationRequest.findUnique({
    where: { workspaceId_userId_projectId_mutationId: { ...scope, mutationId: requestId } },
    select: { id: true, workspaceId: true, userId: true, projectId: true, generationId: true, status: true, expiresAt: true },
  });
  if (!message && !generation) return result(state.homeReleasedAt ? "RELEASED" : "NOT_ACCEPTED");
  if (state.homeReleasedAt || !message || (message.input as { homeStart?: boolean } | null)?.homeStart !== true ||
      (message.intent as { modelStatus?: string } | null)?.modelStatus === "UNKNOWN") return result("UNKNOWN");
  if (generation || message.generationRequestId) {
    if (!generation || generation.id !== message.generationRequestId) return result("UNKNOWN");
    if (generation.status === "FAILED") return result("FAILED");
    if (generation.status !== "SUCCEEDED") return result(generation.expiresAt <= new Date() ? "UNKNOWN" : "RUNNING");
    const { resultState } = await readStudioGenerationResults(generation, db);
    return result(resultState === "READY" ? "SUCCEEDED" : resultState === "FAILED" ? "FAILED" : "RUNNING");
  }
  if (message.status === "CLARIFICATION") return result("CLARIFICATION");
  if (message.status === "FAILED") return result(message.intentModelStartedAt && !message.intent ? "UNKNOWN" : "FAILED");
  if (["PENDING", "RUNNING"].includes(message.status) && message.expiresAt > new Date()) return result("RUNNING");
  return result("UNKNOWN");
}

export async function readHomeReceipt(workspaceId: string, userId: string, raw: unknown) {
  const { requestId } = WorkbenchHomeQuery.parse(raw);
  await requireWorkspaceRole(workspaceId, userId, "VIEWER");
  return homeReceipt(prisma, workspaceId, userId, requestId);
}

export async function releaseHomeDraft(workspaceId: string, userId: string, raw: unknown) {
  const input = WorkbenchHomeRelease.parse(raw);
  await requireWorkspaceRole(workspaceId, userId, "EDITOR");
  return prisma.$transaction(async tx => {
    // Same lock order as submitStudioConversation. Re-read *after* waiting.
    await requireArtifactWrite(tx, workspaceId, input.projectId, userId);
    const current = await homeReceipt(tx, workspaceId, userId, input.requestId);
    if (current.projectId !== input.projectId || current.checksum !== input.checksum)
      throw new ApiException(409, "首页需求与原项目不一致，已保留原记录。");
    if (current.status !== "NOT_ACCEPTED") return current;
    await tx.workbenchProjectState.update({
      where: { projectId: input.projectId, workspaceId, creationKey: homeCreationKey(workspaceId, userId, input.requestId) },
      data: { homeReleasedAt: new Date() },
    });
    return WorkbenchHomeReceipt.parse({ ...input, status: "RELEASED" });
  }, { isolationLevel: "ReadCommitted" });
}
