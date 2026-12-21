import { randomUUID } from "node:crypto";
import { STUDIO_IMAGE_RECEIPT_RECOVERY_MS } from "@brandai/contracts";
import { prisma, Prisma } from "@brandai/db";
import { StudioGenerationInput, StudioGenerationQuery, StudioGenerationView, StudioWorkflowTarget, STUDIO_GENERATION_TTL_MS, STUDIO_GENERATION_COMMIT_GRACE_MS } from "@brandai/contracts";
import { ApiException } from "./api";
import { requireWorkspaceRole } from "./workspace";
import { requireStudioMaterialProject } from "./studio-materials";
import { prepareStudioGeneration, requireStudioGenerationServices, hashStudioPayload, assertStudioGenerationCapacity } from "./studio-generation-policy";
import { reserveGenerationQuotaInTransaction } from "./quota";
import { enqueueStudioGeneration } from "./studio-generation-queue";
import { readStudioGenerationResults } from "./studio-generation-artifacts";
import type { GenerateJobData } from "./workers/generate.worker";
import type { StudioConversationAcceptance } from "./studio-generation-policy";
import { lockStudioIntake } from "./studio-intake-lock";
import { generatedPsdLayerCount, generatedPsdLayerMode } from "./studio-generated-psd-state";
import { SolDecompositionTarget } from "./sol-decomposition-identity";
type Receipt = Prisma.StudioGenerationRequestGetPayload<Record<string, never>>;
export type StudioGenerationLease = { messageId: string; attemptToken: string };
async function requireConversationLease(tx: Prisma.TransactionClient, workspaceId: string, userId: string, projectId: string, lease: StudioGenerationLease) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT m."id" FROM "StudioConversationMessage" m
    JOIN "StudioConversation" c ON c."id" = m."conversationId"
    WHERE m."id" = ${lease.messageId} AND m."attemptToken" = ${lease.attemptToken} AND m."status" = 'RUNNING'
      AND m."expiresAt" > clock_timestamp() AND c."workspaceId" = ${workspaceId} AND c."userId" = ${userId} AND c."projectId" = ${projectId}
    FOR UPDATE OF m`;
  if (!rows.length) throw new ApiException(409, "消息处理租约已结束，未受理新的付费生成，请读取原任务确认。");
}

async function receipt(row: Receipt, canWrite = true) {
  const results = await readStudioGenerationResults(row);
  const edited = (row.jobData as {studioEdit?: {shapeId?: unknown;decomposition?:unknown}})?.studioEdit;
  const sourceShape = StudioWorkflowTarget.shape.shapeId.safeParse(edited?.shapeId);
  const reviewOrigin = (row.jobData as {studioReviewOrigin?:unknown})?.studioReviewOrigin;
  const layer = SolDecompositionTarget.safeParse(edited?.decomposition);
  let layerEdit;
  if (layer.success && layer.data.shapeId===sourceShape.data) {
    const {assetId,assetSha256,shapeId,width,height}=layer.data;
    const output=results.results[0];
    let alphaVerified=false;
    if (row.status==="SUCCEEDED" && results.resultState==="READY" && results.results.length===1 &&
      output?.mimeType==="image/png" && output.width===width && output.height===height) {
      const version=await prisma.generationVersion.findFirst({where:{id:output.versionId,generationId:row.generationId,
        width,height,params:{path:["solLayerAlphaVerified"],equals:true},studioGeneratedMaterial:{requestId:row.id,
          workspaceId:row.workspaceId,projectId:row.projectId,userId:row.userId,status:"SUCCEEDED",assetId:output.assetId,
          sha256:output.assetSha256}},select:{id:true}});
      alphaVerified=!!version;
    }
    layerEdit={assetId,shapeId,assetSha256,width,height,alphaVerified};
  }
  const grace = STUDIO_GENERATION_COMMIT_GRACE_MS + (row.receiptCheckpoint ? STUDIO_IMAGE_RECEIPT_RECOVERY_MS : 0);
  const visibleUntil = row.status === "RUNNING" ? new Date(row.expiresAt.getTime() + grace) : row.expiresAt;
  return StudioGenerationView.parse({ mode: (row.jobData as {studioEdit?: unknown})?.studioEdit ? "modify" : "generate", psdLayerCount: generatedPsdLayerCount(row.jobData), psdLayerMode: generatedPsdLayerMode(row.jobData), requestId: row.id, mutationId: row.mutationId, projectId: row.projectId, generationId: row.generationId,
    ...(edited && sourceShape.success ? { sourceShapeId: sourceShape.data } : {}),
    ...(reviewOrigin !== undefined && {reviewOrigin}),
    ...(layerEdit ? {layerEdit} : {}),
    status: row.status, progress: null, expiresAt: visibleUntil.toISOString(), displayText: row.prompt, error: row.error,
    ...results, canRetryArchive: canWrite && results.canRetryArchive });
}

const queueExpiryMessage = "生成任务排队超时，请重新提交。";
const runningExpiryMessage = "生成任务超时，结果未确认；系统不会自动再次调用生成服务。";

export async function expireStudioGenerations(scope?: { workspaceId: string; projectId: string; userId: string; id?: string }) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - STUDIO_GENERATION_COMMIT_GRACE_MS);
  const receiptCutoff = new Date(cutoff.getTime() - STUDIO_IMAGE_RECEIPT_RECOVERY_MS);
  return prisma.$transaction(async tx => {
    const expired: Prisma.StudioGenerationRequestWhereInput = { ...scope, OR: [
      { status: "PENDING", expiresAt: { lte: now } },
      { status: "RUNNING", receiptCheckpoint: null, expiresAt: { lte: cutoff } },
      { status: "RUNNING", receiptCheckpoint: { not: null }, expiresAt: { lte: receiptCutoff } },
    ] };
    const rows = await tx.studioGenerationRequest.findMany({ where: expired, take: 100,
      select: { id: true, generationId: true, providerStartedAt: true } });
    for (const row of rows) {
      const error = row.providerStartedAt ? runningExpiryMessage : queueExpiryMessage;
      const changed = await tx.studioGenerationRequest.updateMany({ where: { id: row.id, ...expired, providerStartedAt: row.providerStartedAt }, data: { status: "FAILED", receiptCheckpoint: null, error } });
      if (changed.count) {
        await tx.generation.updateMany({ where: { id: row.generationId }, data: { status: "FAILED", error, finishedAt: new Date() } });
        await tx.studioGenerationOutput.updateMany({ where: { requestId: row.id }, data: { imageUrl: null } });
      }
    }
  });
}

/** Both native entry points reserve quota and create the durable request in the caller's transaction. */
export async function acceptStudioGeneration(tx: Prisma.TransactionClient,
  identity: { workspaceId: string; userId: string; projectId: string; mutationId: string },
  input: StudioGenerationInput, payloadHash: string, accepted?: StudioConversationAcceptance, lease?: StudioGenerationLease, pilotBindingId?:string) {
  const { workspaceId, userId } = identity;
  await lockStudioIntake(tx, 2);
  if (lease) await requireConversationLease(tx, workspaceId, userId, input.projectId, lease);
  const duplicate = await tx.studioGenerationRequest.findUnique({ where: { workspaceId_userId_projectId_mutationId: identity } });
  if (duplicate) {
    if (duplicate.payloadHash !== payloadHash) throw new ApiException(409, "生成请求标识已用于其他内容。");
    return duplicate;
  }
  const unfinished: Prisma.StudioGenerationRequestWhereInput = { OR: [{ status: { in: ["PENDING", "RUNNING"] } }, { outputs: { some: { imageUrl: { not: null } } } }] };
  const [local, global] = await Promise.all([tx.studioGenerationRequest.count({ where: { ...unfinished, workspaceId } }), tx.studioGenerationRequest.count({ where: unfinished })]);
  assertStudioGenerationCapacity(local, global);
  const prepared = await prepareStudioGeneration(tx, workspaceId, userId, input, accepted, pilotBindingId);
  if (lease) await requireConversationLease(tx, workspaceId, userId, input.projectId, lease);
  const generation = await reserveGenerationQuotaInTransaction(tx, { workspaceId, make: () => prepared.generationData });
  const id = "sgr_" + randomUUID().replace(/-/g, "");
  return tx.studioGenerationRequest.create({ data: { id, ...identity, payloadHash, prompt: input.prompt,
    sizeSelection: input.sizeSelection as Prisma.InputJsonValue, workflowRevision: input.workflowRevision, documentRevision: input.documentRevision,
    generationId: generation.id, contextHash: prepared.contextHash,
    jobData: { ...prepared.jobData, generationId: generation.id } as unknown as Prisma.InputJsonValue,
    expiresAt: new Date(Date.now() + STUDIO_GENERATION_TTL_MS) } });
}

/** All quota reservations need the same isolation, including approvals from a saved brief. */
export async function runStudioGenerationIntake<T>(accept: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(accept, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
    } catch (error) {
      // Next can load separate Prisma runtime instances for the client and the route.
      // A database error code survives that module boundary; instanceof does not.
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (attempt >= 3 || (code !== "P2034" && code !== "P2002")) throw error;
    }
  }
}

export async function submitStudioGeneration(workspaceId: string, userId: string, raw: unknown, accepted?: StudioConversationAcceptance, lease?: StudioGenerationLease) {
  await requireWorkspaceRole(workspaceId, userId, "EDITOR");
  const input = StudioGenerationInput.parse(raw);
  await requireStudioMaterialProject(workspaceId, userId, input.projectId, true);
  const identity = { workspaceId, userId, projectId: input.projectId, mutationId: input.mutationId };
  const payloadHash = hashStudioPayload(accepted ? { input, accepted } : input);
  const replay = await prisma.studioGenerationRequest.findUnique({ where: { workspaceId_userId_projectId_mutationId: identity } });
  if (replay) {
    if (replay.payloadHash !== payloadHash) throw new ApiException(409, "同一次生成请求不能改成其他内容，请重新提交。");
    return readStudioGeneration(workspaceId, userId, { projectId: input.projectId, requestId: replay.id });
  }
  await requireStudioGenerationServices();
  await expireStudioGenerations();
  const row = await runStudioGenerationIntake(tx => acceptStudioGeneration(tx, identity, input, payloadHash, accepted, lease));
  if (row.status === "PENDING") await enqueueStudioGeneration(row.id, row.jobData as unknown as GenerateJobData);
  return receipt(row);
}

export async function readStudioGeneration(workspaceId: string, userId: string, raw: unknown) {
  const { projectId, requestId } = StudioGenerationQuery.parse(raw);
  const { role } = await requireWorkspaceRole(workspaceId, userId, "VIEWER");
  if (!await prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { id: true } })) throw new ApiException(404, "项目不存在。");
  await expireStudioGenerations({ workspaceId, userId, projectId, ...(requestId ? { id: requestId } : {}) });
  const rows = await prisma.studioGenerationRequest.findMany({ where: { workspaceId, userId, projectId, ...(requestId ? { id: requestId } : {}) }, orderBy: { createdAt: "desc" }, take: requestId ? 1 : 50 });
  const canWrite = role === "OWNER" || role === "EDITOR";
  if (requestId) { if (!rows[0]) throw new ApiException(404, "生成请求不存在。"); return receipt(rows[0], canWrite); }
  return { requests: await Promise.all(rows.map(row => receipt(row, canWrite))) };
}

/** Durable DB outbox recovery: jobs have stable IDs and a single provider claim. */
export async function dispatchStudioGenerations() {
  await expireStudioGenerations();
  const pending = await prisma.studioGenerationRequest.findMany({ where: { status: "PENDING", providerStartedAt: null, expiresAt: { gt: new Date() } }, take: 32, orderBy: { createdAt: "asc" } });
  const submitted = await prisma.studioGenerationRequest.findMany({ where: { status: "RUNNING", receiptCheckpoint: { not: null },
      expiresAt: { gt: new Date(Date.now() - STUDIO_IMAGE_RECEIPT_RECOVERY_MS) } },
    take: 32, orderBy: { expiresAt: "asc" }, select: { id: true, jobData: true } });
  // The stable Bull job ID leaves a live original owner in place. A stalled
  // delivery (or lost queue state) can only enter the worker's read-only branch.
  await Promise.all([...pending, ...submitted].map(row => enqueueStudioGeneration(row.id, row.jobData as unknown as GenerateJobData)));
}
