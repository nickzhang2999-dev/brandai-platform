import type { Prisma } from '@brandai/db';
import { ensureLibrary } from './library';
import type { LibraryScope } from './library-scope';

// Both admin and workspace actions take the same library lock before calling
// this helper. A running import keeps its original authority and queue identity.
export async function queueManualSync(tx: Prisma.TransactionClient, library: LibraryScope,
  workspaceId: string, userId: string, fromOmniCenter = false) {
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
