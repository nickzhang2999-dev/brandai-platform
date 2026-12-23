import type { InspirationLibraryCreateInput } from '@brandai/contracts';
import { ARCHIVE_LIBRARY, LIVE_LIBRARY, isLiveOwner, previewLiveStage } from './preview-libraries';
import { prisma } from '@brandai/db';
import { ApiException } from '../api';
import { receiverOrigin, syncConfigured } from './config';
import { sharedLibraryId, sharedLibrarySetupId, sourceLibrary } from './library';
import { DailyReceiptError, dailyReceiptsEnabled, initializeConfiguredDailyPolicy } from './daily-receipts';

function ownerInitialDailyTarget() {
  const raw = process.env.INSPIRATION_SHARED_INITIAL_DAILY_TARGET?.trim();
  if (!raw) return undefined;
  if (!/^(100|200|300|400|500)$/.test(raw)) throw new ApiException(503, '首次接收目标配置无效。');
  return Number(raw);
}

/** Deployment-selected owner only; no role promotion or client-selected tenant. */
export function ownerSharedLibrarySetup(userId: string) {
  const ownerId = process.env.INSPIRATION_SHARED_SETUP_OWNER_ID?.trim();
  if (!ownerId || ownerId.length > 128 || /\s/.test(ownerId)) {
    throw new ApiException(503, '公司灵感库自助初始化尚未配置。');
  }
  if (userId !== ownerId) throw new ApiException(403, '当前账号不能初始化指定的公司灵感库。');
  const libraryId = sharedLibrarySetupId();
  if (!libraryId) throw new ApiException(503, '公司灵感库初始化标识尚未配置。');
  return { ownerId, libraryId };
}

function requireMatchingIdentity(identity: { ownerId: string } | null, ownerId: string) {
  if (identity && identity.ownerId !== ownerId) throw new ApiException(409, '该库标识已绑定原所有者，不能重新分配。');
}

/** Caller has verified actual workspace ownership. This is a read-only hint for owner setup. */
export async function ownerCanInitializeSharedLibrary(userId: string, requestedId?: string) {
  if (process.env.INSPIRATION_SHARED_SETUP_OWNER_ID?.trim() !== userId) return false;
  const activeId = sharedLibraryId();
  if (!activeId || (requestedId !== undefined && requestedId !== activeId) ||
      ownerSharedLibrarySetup(userId).libraryId !== activeId) return false;

  return prisma.$transaction(async tx => {
    const existing = await tx.inspirationLibrary.findUnique({ where: { id: activeId }, select: { id: true } });
    if (existing) return false;
    requireMatchingIdentity(await tx.inspirationLibraryIdentity.findUnique({
      where: { id: activeId }, select: { ownerId: true },
    }), userId);
    if (!receiverOrigin() || !syncConfigured('SHARED', activeId)) {
      throw new ApiException(503, '知识发布连接尚未配置。');
    }
    const target = ownerInitialDailyTarget();
    const tracksReceipts = dailyReceiptsEnabled(userId);
    if (target !== undefined && !tracksReceipts) throw new ApiException(503, '请先启用指定公司的接收计量。');
    if (tracksReceipts) {
      const policy = await tx.inspirationDailyPolicy.findUnique({ where: { ownerId: userId }, select: { target: true } });
      if (!policy && target === undefined) throw new ApiException(503, '请先配置指定公司的首次接收目标。');
      if (policy && target !== undefined && policy.target !== target) {
        throw new ApiException(409, '公司已有不同的接收目标，首次初始化不会覆盖现有政策。');
      }
    }
    return true;
  }, { isolationLevel: 'RepeatableRead' });
}

/** Caller authenticates either an administrator or the explicitly configured owner. */
export async function initializeSharedLibrary(input: InspirationLibraryCreateInput, options?: { ownerSelfSetup: true }) {
  if (input.libraryId !== sharedLibrarySetupId()) throw new ApiException(409, '请先配置指定的公司灵感库。');
  if (input.libraryId === LIVE_LIBRARY && (options?.ownerSelfSetup || previewLiveStage() !== 'staging' ||
      !input.workspaceId || !isLiveOwner(input.ownerId)))
    throw new ApiException(403, '请在预览站管理后台核对新库与原公司的绑定。');
  let target: number | undefined;
  if (options?.ownerSelfSetup) {
    const configured = ownerSharedLibrarySetup(input.ownerId);
    if (configured.libraryId !== input.libraryId || !input.workspaceId) throw new ApiException(409, '公司灵感库初始化范围不一致。');
    target = ownerInitialDailyTarget();
  }
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inspiration-library:${input.libraryId}`}))`;
    if (input.libraryId === LIVE_LIBRARY) {
      const original = await tx.inspirationLibrary.findUnique({where:{id:ARCHIVE_LIBRARY}});
      const identity = await tx.inspirationLibraryIdentity.findUnique({where:{id:ARCHIVE_LIBRARY}});
      if (original?.kind !== 'SHARED' || original.ownerId !== input.ownerId || identity?.ownerId !== original.ownerId)
        throw new ApiException(409, '原库归属未核对，请勿切换。');
    }
    // Revalidate and pin ownership through commit, including concurrent transfers.
    if (input.workspaceId) {
      const brands = await tx.$queryRaw<Array<{ ownerId: string }>>`SELECT "ownerId" FROM "BrandWorkspace" WHERE "id"=${input.workspaceId} FOR SHARE`;
      if (brands[0]?.ownerId !== input.ownerId) throw new ApiException(409, '所选品牌归属已变化或品牌不可用，请刷新后重新确认。');
    }
    const identity = await tx.inspirationLibraryIdentity.findUnique({ where: { id: input.libraryId } });
    requireMatchingIdentity(identity, input.ownerId);
    const existing = await tx.inspirationLibrary.findUnique({ where: { id: input.libraryId } });
    if (existing && (existing.kind !== 'SHARED' || existing.ownerId !== input.ownerId)) throw new ApiException(409, '该库标识已属于其他范围，不能覆盖。');
    const owner = await tx.user.findUnique({ where: { id: input.ownerId }, select: { isActive: true } });
    if (!owner?.isActive) throw new ApiException(404, '指定的公司所有者不可用。');
    if (target !== undefined) {
      try { await initializeConfiguredDailyPolicy(tx, input.ownerId, target); }
      catch (error) {
        if (error instanceof DailyReceiptError) throw new ApiException(error.status, error.message);
        throw error;
      }
    }
    if (!identity) await tx.inspirationLibraryIdentity.create({ data: { id: input.libraryId, ownerId: input.ownerId } });
    if (existing) return { sourceLibrary: sourceLibrary(existing), created: false };
    const library = await tx.inspirationLibrary.create({ data: { id: input.libraryId, kind: 'SHARED', ownerId: input.ownerId } });
    return { sourceLibrary: sourceLibrary(library), created: true };
  });
}
