import { InspirationReceiveReceipt, OmniCenter, OmniProbeResult, type OmniCenterTask, type OmniSettings } from "@brandai/contracts";
import { prisma, type InspirationLibraryTask } from "@brandai/db";
import { automaticStopped, readOmniSettings, receptionPaused } from "../omni-policy";
import { receptionStopReason } from "./sync-status";
import { contentSyncMode, inspirationEnabled, receiveSource } from "./config";
import { omniActionScope, probeKind } from "./omni-admin-actions";

const taskFields = { id: true, status: true, updatedAt: true, expiresAt: true, resultJson: true } as const;
type Task = Pick<InspirationLibraryTask, keyof typeof taskFields>;

function presentTask(row: Task | null, probe: boolean): OmniCenterTask | null {
  if (!row) return null;
  const expired = (row.status === "PENDING" || row.status === "RUNNING") &&
    (!row.expiresAt || +row.expiresAt <= Date.now());
  const task: OmniCenterTask = {
    id: row.id, status: expired ? "FAILED" : row.status, at: row.updatedAt.toISOString(), message: null,
  };
  if (expired) return { ...task, message: "任务已超时。请先核对最新状态。" };
  if (task.status === "PENDING" || task.status === "RUNNING") return task;
  // Never relay provider messages, exception text, job inputs or credentials.
  if (!probe) {
    const stopReason = receptionStopReason(row.status, row.resultJson);
    if (stopReason) return { ...task, stopReason, message: stopReason === "paused" ? receptionPaused : automaticStopped };
    return { ...task, message: task.status === "FAILED" ? "接收未完成，请检查发布源和接收权限。" : null };
  }
  const result = OmniProbeResult.safeParse(row.resultJson);
  if (!result.success) return { ...task, status: "FAILED", message: "连接测试没有可核实的结果。" };
  const tested = (s: string) => s === "connected" || s === "empty" ? true : s === "failed" ? false : null;
  const publisher = tested(result.data.publisher), methods = tested(result.data.methods);
  const failed = task.status === "FAILED" || publisher === false || methods === false || !(publisher || methods);
  const notes: string[] = [];
  if (result.data.publisher === "empty") notes.push("发布源可达，暂无发布。");
  if (result.data.methods === "empty") notes.push("方法服务可达，本次检索为空。");
  if (failed) notes.push("部分连接未通过，请检查部署和授权。");
  return { ...task, status: failed ? "FAILED" : "SUCCEEDED", publisher, methods, message: notes.join("") || null };
}

function visibleCounts(task: Task | null, libraryId: string, source: string, activeRelease: string | null) {
  const result = task?.resultJson;
  if (!result || typeof result !== "object" || Array.isArray(result) || result.libraryId !== libraryId) return null;
  const parsed = InspirationReceiveReceipt.safeParse(result.receipt);
  if (!parsed.success || parsed.data.source !== source || parsed.data.toReleaseId !== activeRelease) return null;
  const { added, updated, removed, unchanged } = parsed.data;
  return { added, updated, removed, unchanged };
}

/** Only the current authorized shared library may contribute task or release history. */
export async function getOmniCenter(userId: string, saved?: OmniSettings): Promise<OmniCenter> {
  const settings = saved ?? await readOmniSettings();
  const scope = await omniActionScope(userId);
  const enabled = inspirationEnabled();
  const source = scope ? receiveSource("SHARED", scope.libraryId) : "unconfigured";
  const shared = scope && enabled ? scope.libraryId : null;
  const [state, sync, success, probe] = shared ? await Promise.all([
    prisma.inspirationState.findUnique({ where: { libraryId: shared },
      select: { lastSyncAt: true, lastWithdrawalAt: true, activeRelease: true } }),
    prisma.inspirationLibraryTask.findFirst({
      where: { inspirationLibraryId: shared, kind: "INSPIRATION_SYNC" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: taskFields,
    }),
    prisma.inspirationLibraryTask.findFirst({
      where: { inspirationLibraryId: shared, kind: "INSPIRATION_SYNC", status: "SUCCEEDED" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }], select: taskFields,
    }),
    // A probe for a different deployment capability, workspace or policy must
    // not keep a green badge visible after switching sources or revoking access.
    scope?.canProbe ? prisma.inspirationLibraryTask.findFirst({
      where: { inspirationLibraryId: shared, workspaceId: scope.workspaceId, kind: probeKind,
        inputJson: { path: ["revision"], equals: settings.revision },
        AND: [
          { inputJson: { path: ["publisher"], equals: scope.canSync } },
          { inputJson: { path: ["methods"], equals: scope.methodsConfigured && settings.policy.allowSearch } },
        ] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: taskFields,
    }) : null,
  ]) : [null, null, null, null];
  return OmniCenter.parse({
    ...settings,
    publisher: {
      source, enabled,
      automaticAllowed: !!shared && source === "publisher" && !!scope?.canSync && contentSyncMode() === "automatic",
      canManage: !!shared && source === "publisher" && !!scope?.canSync,
      canSync: !!shared && source === "publisher" && !!scope?.canSync && settings.policy.receiveEnabled,
      lastSyncAt: state?.lastSyncAt?.toISOString() ?? null,
      lastWithdrawalAt: state?.lastWithdrawalAt?.toISOString() ?? null,
      lastReceipt: shared && state?.lastSyncAt && success && success.updatedAt >= state.lastSyncAt
        ? visibleCounts(success, shared, source, state.activeRelease) : null,
    },
    methods: { configured: !!scope?.methodsConfigured },
    canProbe: !!shared && !!scope?.canProbe,
    probe: presentTask(probe, true),
    sync: presentTask(sync, false),
  });
}
