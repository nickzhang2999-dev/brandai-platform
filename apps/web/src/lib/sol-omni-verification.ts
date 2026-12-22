import { randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@brandai/db";
import { SolMethodCheck } from "@brandai/contracts";
import { z } from "zod";
import { SOL_TASK_KIND, sessionWork } from "./sol-agent-work";
import {
  OmniMethodKey, omniMethodsEnabled, omniMethodKeysBound, omniVerificationWorkerWorkspace,
  recheckOmniMethods, type OmniScope,
} from "./sol-omni-methods";
import { enqueueStudioCopywriting } from "./studio-copywriting-queue";
import { requireArtifactWrite } from "./studio-generation-artifacts";
import { hashStudioPayload } from "./studio-generation-policy";
import { readOmniSettings } from "./omni-policy";
import { allowsMethodPlanning } from "./sol-method-research";

// Internal outbox only. Never return the task row, proof or keys to the browser.
const kind = "SOL_OMNI_METHOD_VERIFY_V1";
const waitMs = 17_000, proofMs = 3_000, windowMs = 60_000;
const unavailable = { status: "unavailable" } as const;
type Check = typeof unavailable | { status: "pending"; ticket: string } | { status: "verified"; proof: string };
const ticketInput = z.object({
  briefId: SolMethodCheck.shape.briefId, userId: z.string().min(1), proof: z.string().regex(/^[0-9a-f]{64}$/),
  policyRevision:z.number().int().positive().safe().optional(),
}).strict();
const sourceInput = z.object({
  userId: z.string(), pilotBindingId: z.string(), planner: z.literal("dsh"),
  session: z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }),
  sessionStopped: z.literal(false).optional(), withdrawnAt: z.never().optional(),
  seenMethods: z.array(OmniMethodKey).min(1).max(24),
});

export function omniBriefDigest(row: { id: string; inputJson: unknown; resultJson: unknown }) {
  return hashStudioPayload({ id: row.id, inputJson: row.inputJson, resultJson: row.resultJson });
}

// Use the same workspace lock and ordering as stopPosterWork. No outbound I/O
// inside this transaction. A failed local check must never grant a new ticket.
async function withBrief<T>(scope: OmniScope, briefId: string,
  act: (tx: Prisma.TransactionClient, proof: string, keys: OmniMethodKey[], revision:number) => Promise<T>) {
  const { workspaceId, userId, projectId } = scope;
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '450ms'`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
    await requireArtifactWrite(tx, workspaceId, projectId, userId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('app-settings:omni'))`;
    const {policy,revision}=await readOmniSettings(tx);
    if (!allowsMethodPlanning(policy)) throw new Error("Method access paused");
    const user = await tx.user.findUnique({ where: { id: userId }, select: { isActive: true } });
    const row = await tx.asyncTask.findFirst({
      where: { id: briefId, kind: SOL_TASK_KIND, workspaceId, refId: projectId, status: "SUCCEEDED",
        inputJson: { path: ["userId"], equals: userId } },
      select: { id: true, inputJson: true, resultJson: true },
    });
    const saved = sourceInput.safeParse(row?.inputJson);
    if (!user?.isActive || !row?.resultJson || !saved.success || saved.data.userId !== userId ||
        saved.data.pilotBindingId !== process.env.SOL_PILOT_BINDING_ID ||
        !omniMethodKeysBound(scope, saved.data.seenMethods)) throw new Error("Unavailable brief");
    const chain = await sessionWork(tx, workspaceId, projectId, userId, saved.data.session.id);
    if (chain.stopped || chain.withdrawn) throw new Error("Unavailable session");
    return act(tx, omniBriefDigest(row), saved.data.seenMethods,revision);
  }, { maxWait: 400, timeout: 1300 });
}

/** Called on Web. The only successful path consumes a fresh Worker decision by CAS.
 * The returned proof is for an immediate comparison with the live row on Web. */
export async function verifyOmniBrief(scope: OmniScope, briefId: string, ticket?: string): Promise<Check> {
  if (!omniMethodsEnabled(scope) || !SolMethodCheck.safeParse({ briefId, ticket }).success) return unavailable;
  const { workspaceId, userId, projectId } = scope;
  try {
    return await withBrief<Check>(scope, briefId, async (tx, proof, _keys, revision) => {
      const now = new Date();
      const input = { userId, briefId, proof, ...(revision && {policyRevision:revision}) };
      const slot = { workspaceId, refId: projectId, kind, inputJson: { equals: input },
        refCount: 0, expiresAt: { gt: now } };
      if (ticket) {
        const row = await tx.asyncTask.findFirst({ where: { ...slot, id: ticket }, select: { status: true } });
        if (row?.status === "PENDING" || row?.status === "RUNNING") return { status: "pending", ticket };
        if (row?.status !== "SUCCEEDED") return unavailable;
        const consumed = await tx.asyncTask.updateMany({
          where: { ...slot, id: ticket, status: "SUCCEEDED", expiresAt: { gt: new Date() },
            updatedAt: { gt: new Date(Date.now() - proofMs) } },
          data: { refCount: 1, expiresAt: now },
        });
        return consumed.count === 1 ? { status: "verified", proof } : unavailable;
      }
      // Reuse only in-flight work for the same immutable brief. A new open
      // cannot reuse an earlier successful decision, even inside its TTL.
      const active = ["PENDING", "RUNNING"] as const;
      const previous = await tx.asyncTask.findFirst({ where: { ...slot, status: { in: [...active] } }, select: { id: true } });
      if (previous) return { status: "pending", ticket: previous.id };
      const recent = await tx.asyncTask.count({ where: { kind, workspaceId, createdAt: { gt: new Date(+now - windowMs) } } });
      const queued = await tx.asyncTask.count({ where: { kind, workspaceId, status: { in: [...active] }, expiresAt: { gt: now } } });
      if (recent >= 30 || queued >= 4) return unavailable;
      const id = randomUUID();
      await tx.asyncTask.create({ data: { id, kind, workspaceId, refId: projectId,
        status: "PENDING", inputJson: input, expiresAt: new Date(+now + waitMs) } });
      return { status: "pending", ticket: id };
    });
  } catch { return unavailable; }
}

// Existing copywriting queue sweep. A disabled deployment has no producer.
// Keep a minute of tiny receipts for the intake limit, never the method text.
export async function dispatchOmniVerifications() {
  const workspaceId = omniVerificationWorkerWorkspace();
  if (!workspaceId) return;
  const where = { kind, workspaceId };
  await prisma.asyncTask.deleteMany({ where: { ...where, createdAt: { lt: new Date(Date.now() - windowMs) } } });
  const rows = await prisma.asyncTask.findMany({
    where: { ...where, status: "PENDING", expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "asc" }, take: 4, select: { id: true },
  });
  await Promise.all(rows.map(row => enqueueStudioCopywriting(row.id, "sol-omni-verify")));
}

export async function runOmniVerification(id: string) {
  const workspaceId = omniVerificationWorkerWorkspace();
  if (!workspaceId || !z.string().uuid().safeParse(id).success) return;
  const slot = { id, kind, workspaceId };
  const claimed = await prisma.asyncTask.updateMany({
    where: { ...slot, status: "PENDING", expiresAt: { gt: new Date() } }, data: { status: "RUNNING" },
  });
  if (claimed.count !== 1) return;
  try {
    const task = await prisma.asyncTask.findFirstOrThrow({ where: { ...slot, status: "RUNNING" } });
    const input = ticketInput.parse(task.inputJson);
    if (!task.expiresAt || !task.refId) throw new Error("Incomplete ticket");
    const deadline = +task.expiresAt;
    const scope = { workspaceId, projectId: task.refId, userId: input.userId };
    const live = () => ({ ...slot, status: "RUNNING" as const, inputJson: { equals: input }, refId: scope.projectId,
      expiresAt: { equals: task.expiresAt, gt: new Date() } });
    const inspect = async (finish = false) => withBrief(scope, input.briefId, async (tx, proof, keys, revision) => {
      if (proof !== input.proof || revision!==(input.policyRevision ?? 0)) throw new Error("Brief changed");
      if (finish) {
        const expiry = new Date(Math.min(deadline, Date.now() + proofMs));
        const result = await tx.asyncTask.updateMany({
          where: live(), data: { status: "SUCCEEDED", progress: 100, expiresAt: expiry },
        });
        if (result.count !== 1) throw new Error("Ticket expired");
      } else {
        await tx.asyncTask.findFirstOrThrow({ where: live(), select: { id: true } });
      }
      return keys;
    });
    const keys = await inspect();
    const authorized = await recheckOmniMethods(scope, keys, { deadline, validateTask: async () => { await inspect(); } });
    if (!authorized) throw new Error("Method unavailable");
    await inspect(true);
  } catch {
    await prisma.asyncTask.updateMany({
      where: { ...slot, status: "RUNNING" }, data: { status: "FAILED", expiresAt: new Date() },
    });
  }
}
