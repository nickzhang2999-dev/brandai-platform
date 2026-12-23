import type { Prisma } from '@brandai/db';
import { ApiException } from '../api-exception';
import { readOmniPolicy, receptionPaused } from '../omni-policy';
import { receiveSource, receiverOrigin } from './config';
import { ensureLibrary, sharedLibraryId } from './library';
import type { LibraryScope } from './library-scope';
import { isLiveOwner, LIVE_LIBRARY, previewLiveStage } from './preview-libraries';

// A company preference must not change a private library, a separately
// addressed historical library or the fixed-archive verification path.
export async function requireManualReception(library: LibraryScope, db?: Pick<Prisma.TransactionClient, 'appSetting'>, fromCenter = false) {
  if (library.id === LIVE_LIBRARY) {
    const stage = previewLiveStage();
    if (library.kind !== 'SHARED' || !isLiveOwner(library.ownerId) ||
        !(stage === 'active' || (stage === 'staging' && fromCenter)) || receiveSource('SHARED', library.id) !== 'publisher')
      throw new ApiException(403, '当前接收范围已变化，请刷新后核对。');
  } else if (library.kind !== 'SHARED' || library.id !== sharedLibraryId() ||
      receiveSource(library.kind, library.id) !== 'publisher') return;
  if (!receiverOrigin()) throw new ApiException(503, '公司灵感库接收地址尚未配置。');
  if (!(await readOmniPolicy(db)).receiveEnabled) throw new ApiException(409, receptionPaused);
}

// Both admin and workspace actions take the same library lock before calling
// this helper. A running import keeps its original authority and queue identity.
export async function queueManualSync(tx: Prisma.TransactionClient, library: LibraryScope,
  workspaceId: string, userId: string, fromOmniCenter = false) {
  await requireManualReception(library, tx, fromOmniCenter);
  await ensureLibrary(tx, library);
  const libraryId = library.id;
  await tx.inspirationState.upsert({ where: { libraryId }, create: { libraryId }, update: {} });
  const existing = await tx.inspirationLibraryTask.findFirst({ where: {
    inspirationLibraryId: libraryId, kind: 'INSPIRATION_SYNC',
    status: { in: ['PENDING', 'RUNNING'] }, expiresAt: { gt: new Date() },
  } });
  const input = { trigger: 'manual', userId, workspaceId, ...(fromOmniCenter && { fromOmniCenter: true }) };
  if (existing) {
    if (existing.status === 'PENDING') {
      // A click can confirm an old automatic intent. Preserve its pinned
      // snapshot, receipt baseline and overall deadline even if a chunk races.
      const previous = existing.inputJson && typeof existing.inputJson === 'object' && !Array.isArray(existing.inputJson)
        ? { ...existing.inputJson } : {};
      delete previous.fromOmniCenter;
      await tx.inspirationLibraryTask.updateMany({
        where: { id: existing.id, status: 'PENDING', updatedAt: existing.updatedAt },
        data: { inputJson: { ...previous, ...input } },
      });
    }
    return existing;
  }
  return tx.inspirationLibraryTask.create({ data: {
    workspaceId, inspirationLibraryId: libraryId, kind: 'INSPIRATION_SYNC',
    expiresAt: new Date(Date.now() + 6 * 60_000), inputJson: input,
  } });
}
