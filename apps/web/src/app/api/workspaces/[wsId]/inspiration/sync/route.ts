import { prisma } from '@brandai/db';
import { ApiException, handleError, ok, parse } from '@/lib/api';
import { requireInspirationUser } from '@/lib/inspiration/request-user';
import { requireWorkspaceRole } from '@/lib/workspace';
import { chatQuota, requireEnabled } from '@/lib/inspiration/service';
import { contentSyncMode, inspirationEnabled, receiveSource, receiverOrigin, syncConfigured } from '@/lib/inspiration/config';
import { lockWorkspace } from '@/lib/inspiration/replica';
import { InspirationReceiveReceipt, InspirationReceiveStatus, InspirationReceptionSaved, InspirationReceptionUpdate, type OmniSettings } from '@brandai/contracts';
import { canReceiveLibrary, resolveLibrary, sharedLibraryId, sourceLibrary } from '@/lib/inspiration/library';
import { automaticStopped, readOmniSettings, receptionPaused, saveOmniSettings } from '@/lib/omni-policy';
import { canManageReception } from '@/lib/inspiration/omni-admin-actions';
import { readReceiptJson } from '@/lib/inspiration/receipt-auth';
import { queueManualSync } from '@/lib/inspiration/manual-sync';
import { snapshotMessage, snapshotStops, verifiedProgress } from '@/lib/inspiration/snapshot-tasks';
import { librarySchedule } from '@/lib/inspiration/sync-schedule';
import {dailyImageLimitMessage,isDailyImageLimitMessage,IMAGE_BATCH_LIMIT_MESSAGE,receptionStopReason} from '@/lib/inspiration/sync-status';
import { requestedLibraryId } from '@/lib/inspiration/library-query';
import { ownerCanInitializeSharedLibrary } from '@/lib/inspiration/library-setup';
import { InspirationLibraryNotReady, type LibraryScope } from '@/lib/inspiration/library-scope';

const timeoutMessage = '接收任务已超时，可重新接收；已接收的内容保留。';
const failureMessage = '接收未完成，请重试或联系管理员检查发布连接。已接收的内容保留。';
const active = ['PENDING', 'RUNNING'];
const safeMessages = new Set([...Object.values(snapshotStops),receptionPaused, automaticStopped, IMAGE_BATCH_LIMIT_MESSAGE, '发布包与当前灵感库的接收范围不一致，请联系管理员检查库配置。',
  '接收权限已变化，请由当前灵感库管理员重新确认。','灵感接收超时，已有内容保留。','灵感库存储容量不足，已保存接收进度，已有内容保留。']);
function safeReceipt(value:unknown, libraryId:string) {
  if (!value || typeof value!=='object' || !('libraryId' in value) || value.libraryId!==libraryId || !('receipt' in value)) return null;
  const receipt=InspirationReceiveReceipt.safeParse(value.receipt);
  return receipt.success ? receipt.data : null;
}

function safeFailure(error: string | null, mode: 'manual' | 'automatic') {
  if (isDailyImageLimitMessage(error)) return dailyImageLimitMessage(mode);
  return error && safeMessages.has(error) ? error : failureMessage;
}

// Only publish the three receiving preferences and verified, library-bound
// receipts. Never expose task inputs, raw diagnostics or Sol research policy.
async function receptionView(libraryId: string, settings: OmniSettings, source: ReturnType<typeof receiveSource>,
  mode: 'manual' | 'automatic', userId: string, wsId: string, eligible: boolean) {
  const { revision, policy: { receiveEnabled, autoSync, intervalMinutes } } = settings;
  const publisher = source === 'publisher' && !!receiverOrigin();
  const where = { inspirationLibraryId: libraryId, kind: 'INSPIRATION_SYNC' };
  const [state, rows, canManage] = await Promise.all([
    prisma.inspirationState.findUnique({ where: { libraryId }, select: { lastSyncAt: true, activeRelease: true } }),
    prisma.inspirationLibraryTask.findMany({
      where: { ...where, status: { in: ['SUCCEEDED', 'FAILED'] } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 5,
      select: { id: true, status: true, updatedAt: true, resultJson: true, error: true },
    }),
    eligible && publisher && canManageReception(userId, libraryId, wsId),
  ]);
  const history = rows.map(row => ({
    id: row.id, status: row.status, updatedAt: row.updatedAt.toISOString(),
    stopReason: receptionStopReason(row.status, row.resultJson),
    receipt: row.status === 'SUCCEEDED' ? safeReceipt(row.resultJson, libraryId) : null,
    error: row.status === 'FAILED' ? safeFailure(row.error, mode) : null,
  }));
  // A short history of stops or errors must not hide the last successful
  // receipt. Only use counts belonging to the active release and transport.
  let success = rows.find(row => row.status === 'SUCCEEDED');
  if (!success && state?.lastSyncAt && rows.length === 5) {
    success = await prisma.inspirationLibraryTask.findFirst({
      where: { ...where, status: 'SUCCEEDED', updatedAt: { gte: state.lastSyncAt } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, status: true, updatedAt: true, resultJson: true, error: true },
    }) ?? undefined;
  }
  const last = success && state?.lastSyncAt && success.updatedAt >= state.lastSyncAt
    ? safeReceipt(success.resultJson, libraryId) : null;
  return { revision, receiveEnabled, autoSync, intervalMinutes, canManage,
    automaticAllowed: publisher && contentSyncMode() === 'automatic',
    lastSyncAt: state?.lastSyncAt?.toISOString() ?? null,
    lastReceipt: last?.source === source && last?.toReleaseId === state?.activeRelease ? last : null, history };
}

export async function GET(request: Request, { params }: { params: Promise<{ wsId: string }> }) {
  try {
    const user = await requireInspirationUser(request,'read'), { wsId } = await params;
    const { role, workspace } = await requireWorkspaceRole(wsId, user.id, 'VIEWER');
    const requestedId = requestedLibraryId(request);
    const enabled = inspirationEnabled();
    let mode = contentSyncMode();
    let library: LibraryScope | null = null;
    let settings: OmniSettings | undefined;
    if (enabled) {
      try {
        library = await resolveLibrary(wsId, requestedId);
        if (library.kind === 'SHARED' && library.id === sharedLibraryId()) settings = await readOmniSettings();
        mode = (await librarySchedule(library, settings?.policy)).mode;
      } catch (error) {
        const missing = error instanceof InspirationLibraryNotReady ||
          (requestedId !== undefined && error instanceof ApiException && error.status === 404);
        if (!missing || role !== 'OWNER' || workspace.ownerId !== user.id ||
            !await ownerCanInitializeSharedLibrary(user.id, requestedId)) throw error;
        return ok(InspirationReceiveStatus.parse({
          enabled, configured: true, mode, canReceive: false, canInitializeSharedLibrary: true,
          canReceiveReason: '公司灵感库尚未初始化。', sourceLibrary: null, task: null,
        }), { headers: { 'Cache-Control': 'no-store' } });
      }
    }
    const source = library ? receiveSource(library.kind,library.id) : 'unconfigured';
    const configured = source!=='unconfigured' && (!settings || source!=='publisher' || !!receiverOrigin());
    const now = new Date();
    const eligible=!!(enabled&&configured&&library&&await canReceiveLibrary(library,user,role));
    const reception = library && settings
      ? await receptionView(library.id, settings, source, mode, user.id, wsId, eligible) : undefined;
    const paused = source === 'publisher' && reception?.receiveEnabled === false;
    const canReceive = eligible && !paused;
    // In manual mode an old unconfirmed automatic queue item is not running
    // reception. Keep the button available so POST can confirm that same task.
    const visibleTasks = mode === 'manual' ? { OR: [
      { status: { not: 'PENDING' as const } }, { inputJson: { path: ['trigger'], equals: 'manual' } },
    ] } : {};
    // Disabled installations expose capability state, never stored task history.
    const select = { id: true, status: true, createdAt: true, updatedAt: true, expiresAt: true, error:true, resultJson:true } as const;
    const pending = enabled&&library ? await prisma.inspirationLibraryTask.findFirst({
      where: { inspirationLibraryId: library!.id, kind: 'INSPIRATION_SYNC', status: { in: ['PENDING', 'RUNNING'] }, expiresAt: { gt: now }, ...visibleTasks },
      orderBy: { createdAt: 'desc' }, select,
    }) : null;
    const latest = pending ?? (enabled&&library ? await prisma.inspirationLibraryTask.findFirst({
      where: { inspirationLibraryId: library!.id, kind: 'INSPIRATION_SYNC', ...visibleTasks }, orderBy: { createdAt: 'desc' }, select,
    }) : null);
    const expired = latest && active.includes(latest.status) && (!latest.expiresAt || latest.expiresAt <= now);
    const task = latest ? {
      id: latest.id, status: expired ? 'FAILED' : latest.status,
      stopReason: receptionStopReason(latest.status, latest.resultJson),
      receipt: latest.status==='SUCCEEDED'&&library ? safeReceipt(latest.resultJson,library.id) : null,
      progressMessage: !expired && active.includes(latest.status) && library ? snapshotMessage(latest.resultJson,library.id) : undefined,
      progress: !expired && active.includes(latest.status) && library ? verifiedProgress(latest.resultJson,library.id) : undefined,
      error: expired ? timeoutMessage : latest.status === 'FAILED'
        ? (library && snapshotMessage(latest.resultJson,library.id,true)) || safeFailure(latest.error, mode) : null,
      createdAt: latest.createdAt.toISOString(), updatedAt: latest.updatedAt.toISOString(), expiresAt: latest.expiresAt?.toISOString() ?? null,
    } : null;
    // A failed advisory quota read must not hide durable reception state.
    // Admission still rechecks both counters under the tenant lock.
    const quota = enabled && library && role!=='VIEWER' ? await chatQuota(workspace.ownerId,user.id).catch(()=>undefined) : undefined;
    return ok(InspirationReceiveStatus.parse({ enabled, configured, source, mode, reception, chatQuota:quota,
      canReceive,canReceiveReason:canReceive?null:paused?receptionPaused:configured?'只有公司灵感库管理员或所有者可以接收新内容。':'灵感库连接尚未配置。',
      sourceLibrary:library?sourceLibrary(library):null,task }), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return handleError(error); }
}

export async function PUT(request: Request, { params }: { params: Promise<{ wsId: string }> }) {
  try {
    const user = await requireInspirationUser(request, 'write'), { wsId } = await params;
    await requireWorkspaceRole(wsId, user.id, 'VIEWER');
    requireEnabled();
    const site = request.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin') throw new ApiException(403, '请从灵感页修改接收设置。');
    if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
      throw new ApiException(415, '请使用 JSON 请求。');
    const input = parse(InspirationReceptionUpdate, await readReceiptJson(request));
    const library = await resolveLibrary(wsId, requestedLibraryId(request));
    if (library.kind !== 'SHARED' || library.id !== input.libraryId || library.id !== sharedLibraryId())
      throw new ApiException(409, '当前灵感库已变化，请刷新后重新确认。');
    const saved = await saveOmniSettings(user.id, input, wsId);
    return ok(InspirationReceptionSaved.parse({ revision: saved.revision }), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return handleError(error); }
}

export async function POST(request: Request, { params }: { params: Promise<{ wsId: string }> }) {
  try {
    const user = await requireInspirationUser(request,'write'), { wsId } = await params;
    const {role}=await requireWorkspaceRole(wsId,user.id,'VIEWER');
    requireEnabled();
    const library=await resolveLibrary(wsId,requestedLibraryId(request));
    if(!await canReceiveLibrary(library,user,role))throw new ApiException(403,'只有公司灵感库管理员或所有者可以接收新内容。');
    if (!syncConfigured(library.kind,library.id)) throw new ApiException(503, '知识发布连接尚未配置。');
    const task = await prisma.$transaction(async tx => {
      await lockWorkspace(tx,library.id);
      return queueManualSync(tx, library, wsId, user.id);
    });
    return ok({ id: task.id, status: task.status }, { status: 202 });
  } catch (error) { return handleError(error); }
}
