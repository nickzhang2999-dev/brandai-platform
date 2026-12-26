import { InspirationReceiveReceipt, OmniCenter, OmniProbeResult, type OmniCenterTask, type OmniSettings } from "@brandai/contracts";
import { prisma, type InspirationLibraryTask } from "@brandai/db";
import { automaticStopped, readOmniSettings, receptionPaused } from "../omni-policy";
import { DAILY_IMAGE_LIMIT_CODE, DAILY_IMAGE_LIMIT_MANUAL, IMAGE_BATCH_LIMIT_CODE, receptionStopReason } from "./sync-status";
import { contentSyncMode, inspirationEnabled, receiveSource } from "./config";
import { omniActionScope, probeKind } from "./omni-admin-actions";
import { snapshotMessage, snapshotStops, verifiedProgress } from "./snapshot-tasks";

const taskFields = { id: true, status: true, updatedAt: true, expiresAt: true, resultJson: true } as const;
type Task = Pick<InspirationLibraryTask, keyof typeof taskFields>;

function receiveFailure(result: Task["resultJson"]) {
  const code = result && typeof result === "object" && !Array.isArray(result) ? result.failureCode : null;
  switch (code) {
    case "SNAPSHOT_INITIALIZATION":
    case "SNAPSHOT_REPLACED":
      return snapshotStops[code];
    case "SNAPSHOT_CAPACITY":
      return "本批所需的暂存空间不足。请核对暂存上限和数据库可用空间，再继续接收。已有内容保留。";
    case DAILY_IMAGE_LIMIT_CODE:
      return DAILY_IMAGE_LIMIT_MANUAL;
    case IMAGE_BATCH_LIMIT_CODE:
      return "本批超过整日接收上限。首次导入请核对初始化版本和图片数，日常更新请联系发布方拆分批次。";
    default:
      return "接收未完成，请检查发布源和接收权限。";
  }
}

function presentTask(row: Task | null, probe: boolean, libraryId?: string): OmniCenterTask | null {
  if (!row) return null;
  const expired = (row.status === "PENDING" || row.status === "RUNNING") &&
    (!row.expiresAt || +row.expiresAt <= Date.now());
  const task: OmniCenterTask = {
    id: row.id, status: expired ? "FAILED" : row.status, at: row.updatedAt.toISOString(), message: null,
  };
  if (expired) return { ...task, message: "任务已超时。请先核对最新状态。" };
  if (task.status === "PENDING" || task.status === "RUNNING") {
    const detail = row.resultJson;
    if (!probe && detail && typeof detail === "object" && !Array.isArray(detail)) {
      if (detail.phase === "VALIDATING") task.message = "正在核对本批清单和分片，已有灵感仍可使用。";
      if (detail.phase === "DOWNLOADING") task.message = "正在分批接收图片，全部核对后才会更新内容。";
      if (libraryId) {
        task.message = snapshotMessage(detail, libraryId) ?? task.message;
        const progress = verifiedProgress(detail, libraryId);
        if (progress) task.progress = progress;
      }
    }
    return task;
  }
  // Never relay provider messages, exception text, job inputs or credentials.
  if (!probe) {
    const stopReason = receptionStopReason(row.status, row.resultJson);
    if (stopReason) return { ...task, stopReason, message: stopReason === "paused" ? receptionPaused : automaticStopped };
    return { ...task, message: task.status === "FAILED" ?
      (libraryId && snapshotMessage(row.resultJson, libraryId, true)) || receiveFailure(row.resultJson) : null };
  }
  const result = OmniProbeResult.safeParse(row.resultJson);
  if (!result.success) return { ...task, status: "FAILED", message: "连接测试没有可核实的结果。" };
  const tested = (s: string) => s === "connected" || s === "empty" ? true : s === "failed" ? false : null;
  const publisher = tested(result.data.publisher), methods = ["search-only","detail-verified"].includes(result.data.methods) ? true : tested(result.data.methods);
  const failed = task.status === "FAILED" || publisher === false || methods === false || !(publisher || methods);
  const notes: string[] = [];
  if (result.data.publisher === "empty") notes.push("发布源可达，暂无发布。");
  if (result.data.methods === "empty") notes.push("方法服务可达，本次检索为空。");
  if (result.data.methods === "search-only") notes.push("仅验证检索，未获准阅读方法详情。");
  if (result.data.methods === "connected") notes.push("历史检索成功，详情尚未核实。");
  if (result.data.methods === "detail-verified") notes.push("方法检索与版本详情已核对。");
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
export async function getOmniCenter(userId: string, saved?: OmniSettings, setup = false): Promise<OmniCenter> {
  const settings = saved ?? await readOmniSettings();
  const scope = await omniActionScope(userId, setup);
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
          { inputJson: { path: ["methods"], equals: !!(scope.methodsConfigured || scope.probeOnly) && settings.policy.allowSearch } },
        ] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: taskFields,
    }) : null,
  ]) : [null, null, null, null];
  return OmniCenter.parse({
    ...settings,
    publisher: {
      source, enabled,
      automaticAllowed: !setup && !!shared && source === "publisher" && !!scope?.canSync && contentSyncMode() === "automatic",
      canManage: !!shared && source === "publisher" && !!scope?.canSync,
      canSync: !!shared && source === "publisher" && !!scope?.canSync && settings.policy.receiveEnabled,
      lastSyncAt: state?.lastSyncAt?.toISOString() ?? null,
      lastWithdrawalAt: state?.lastWithdrawalAt?.toISOString() ?? null,
      lastReceipt: shared && state?.lastSyncAt && success && success.updatedAt >= state.lastSyncAt
        ? visibleCounts(success, shared, source, state.activeRelease) : null,
    },
    methods: { configured: !!scope?.methodsConfigured, ...(scope?.probeOnly && {probeOnly:true}) },
    canProbe: !!shared && !!scope?.canProbe,
    probe: presentTask(probe, true),
    sync: presentTask(sync, false, shared ?? undefined),
  });
}
