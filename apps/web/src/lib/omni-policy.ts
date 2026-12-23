import { InspirationReceptionUpdate, OmniSettings, type OmniPolicy } from "@brandai/contracts";
import { prisma, type Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import { setupPublisherId } from "./inspiration/preview-libraries";

// This is a ceiling on existing deployment permissions, never a credential or
// a grant. Revision zero means the administrator has not changed the defaults.
const initialPolicy: OmniPolicy = {
  receiveEnabled: true,
  autoSync: true,
  intervalMinutes: 30,
  allowSearch: true,
  allowRead: true,
  allowPlan: true,
  allowImages: true,
  independentFallback: true,
};

type PolicyReader = Pick<Prisma.TransactionClient, "appSetting">;

export async function readOmniSettings(db: PolicyReader = prisma): Promise<OmniSettings> {
  const row = await db.appSetting.findUnique({
    where: { id: "singleton" },
    select: { omniPolicy: true },
  });
  if (!row || row.omniPolicy === null) return { revision: 0, policy: { ...initialPolicy } };
  // Only persisted pre-switch preferences get this compatibility default.
  // Writes must always include the master switch, even from an older tab.
  const stored = row.omniPolicy;
  const value = OmniSettings.safeParse(
    typeof stored === "object" && !Array.isArray(stored) &&
    stored.policy && typeof stored.policy === "object" && !Array.isArray(stored.policy)
      ? { ...stored, policy: { receiveEnabled: true, ...stored.policy } }
      : stored,
  );
  if (!value.success || value.data.revision === 0) {
    throw new ApiException(503, "Omni 设置无法核实，请联系管理员检查配置。");
  }
  return value.data;
}

export async function readOmniPolicy(db: PolicyReader = prisma): Promise<OmniPolicy> {
  return (await readOmniSettings(db)).policy;
}

export const imageResearchDisabled = "管理员已关闭原图研究，请取消选图后按案例提问。";

export async function requireOmniImages(db: PolicyReader = prisma) {
  if (!(await readOmniPolicy(db)).allowImages) throw new ApiException(403, imageResearchDisabled);
}

export const receptionPaused = "已暂停接收新灵感，已有案例保留。";
export const automaticStopped = "已改为手动接收，原自动任务已停止。";
const staleSettings = () => new ApiException(409, "Omni 设置已更新，请刷新后重新确认。");

/** Both editors share one revision. The gallery may change only intake preferences. */
export async function saveOmniSettings(userId: string, input: OmniSettings | InspirationReceptionUpdate, workspaceId?: string, setup = false) {
  const before = await readOmniSettings();
  const { revision } = input;
  if (before.revision !== revision) throw staleSettings();
  let policy: OmniPolicy;
  let libraryId: string | undefined;
  if ("policy" in input) {
    policy = OmniSettings.parse(input).policy;
  } else {
    const { libraryId: id, receiveEnabled, autoSync, intervalMinutes } = InspirationReceptionUpdate.parse(input);
    if (!workspaceId) throw staleSettings();
    libraryId = id;
    policy = { ...before.policy, receiveEnabled, autoSync, intervalMinutes };
  }
  const prior = before.policy;
  if (setup) {
    // Trial intake may only pause/resume. The archive never inherits a live
    // sync schedule, and this control cannot enable methods or image analysis.
    libraryId = setupPublisherId() ?? undefined;
    if (!libraryId || workspaceId || !("policy" in input) ||
        (Object.keys(prior) as (keyof OmniPolicy)[]).some(key => key !== "receiveEnabled" && policy[key] !== prior[key]))
      throw staleSettings();
  }
  if (libraryId || policy.receiveEnabled !== prior.receiveEnabled || policy.autoSync !== prior.autoSync ||
      policy.intervalMinutes !== prior.intervalMinutes) {
    const { sharedLibraryId } = await import("./inspiration/library");
    const { canManageReception } = await import("./inspiration/omni-admin-actions");
    const { contentSyncMode } = await import("./inspiration/config");
    libraryId ??= sharedLibraryId() ?? undefined;
    if (!libraryId || !(setup ? await canManageReception(userId, libraryId, workspaceId, true) :
        await canManageReception(userId, libraryId, workspaceId)))
      throw new ApiException(403, "当前账号或发布源不允许修改接收设置。");
    if (contentSyncMode() !== "automatic" && ((!prior.autoSync && policy.autoSync) || prior.intervalMinutes !== policy.intervalMinutes))
      throw new ApiException(409, "当前部署仅允许手动接收，请刷新后重新确认。");
  }
  return prisma.$transaction(async tx => {
    // Same order as admission. Both importers also take this library lock
    // before activation, so a committed pause fences all earlier claims.
    if (libraryId) {
      const { lockLibrary } = await import("./inspiration/replica");
      await lockLibrary(tx, libraryId);
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('app-settings:omni'))`;
    const current = await readOmniSettings(tx);
    if (current.revision !== revision) throw staleSettings();
    const pause = !policy.receiveEnabled && prior.receiveEnabled;
    if (libraryId && (pause || (!policy.autoSync && prior.autoSync))) {
      await tx.inspirationLibraryTask.updateMany({
        where: { inspirationLibraryId: libraryId, kind: "INSPIRATION_SYNC", status: { in: ["PENDING", "RUNNING"] },
          ...(!pause && { inputJson: { path: ["trigger"], equals: "automatic" } }) },
        data: { status: "FAILED", error: pause ? receptionPaused : automaticStopped,
          resultJson: { failureCode: pause ? "RECEPTION_PAUSED" : "SCHEDULE_DISABLED" } },
      });
    }
    const next = OmniSettings.parse({ revision: revision + 1, policy });
    const changes = { omniPolicy: next, updatedById: userId };
    await tx.appSetting.upsert({
      where: { id: "singleton" },
      create: { id: "singleton", ...changes },
      update: changes,
      select: { id: true },
    });
    return next;
  });
}
