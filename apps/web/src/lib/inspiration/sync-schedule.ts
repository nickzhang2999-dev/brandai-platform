import { prisma, type Prisma } from '@brandai/db';
import type { OmniReceptionPreferences } from '@brandai/contracts';
import { readOmniSettings } from '../omni-policy';
import { contentSyncMode, inspirationEnabled, receiveSource, receiverOrigin } from './config';
import { chinaDay } from './daily-receipts';
import { sharedLibraryId } from './library';
import { hasLivePublisherSettings, isLiveOwner, LIVE_LIBRARY, previewLiveStage } from './preview-libraries';
import type { LibraryScope } from './library-scope';
import { lockLibrary } from './replica';
import { DAILY_IMAGE_LIMIT_CODE, IMAGE_BATCH_LIMIT_CODE } from './sync-status';

const minute = 60_000;
type Schedule = { mode: 'manual' | 'automatic'; intervalMinutes: number };
const manual: Schedule = { mode: 'manual', intervalMinutes: 0 };

// The deployment can always require a manual click. The control center
// governs only the active company library, never private workspace schedules.
export async function librarySchedule(library: Pick<LibraryScope, 'kind' | 'id'>, preferences?: OmniReceptionPreferences): Promise<Schedule> {
  if (contentSyncMode() !== 'automatic') return manual;
  if (library.kind === 'WORKSPACE') return hasLivePublisherSettings() ? manual : { mode: 'automatic', intervalMinutes: 5 };
  if (!inspirationEnabled() || library.id !== sharedLibraryId() || !receiverOrigin() ||
      receiveSource('SHARED', library.id) !== 'publisher') return manual;
  const policy = preferences ?? (await readOmniSettings()).policy;
  return policy.receiveEnabled && policy.autoSync ? { mode: 'automatic', intervalMinutes: policy.intervalMinutes } : manual;
}

type ScheduleDB = Pick<Prisma.TransactionClient, 'inspirationLibrary' | 'inspirationLibraryIdentity' | 'brandWorkspace'>;

async function companyReceiver(db: ScheduleDB, id: string, workspaceId?: string) {
  const library = await db.inspirationLibrary.findUnique({
    where: { id }, select: { kind: true, ownerId: true, owner: { select: { isActive: true } } },
  });
  if (library?.kind !== 'SHARED' || !library.owner.isActive) return null;
  if (id === LIVE_LIBRARY && (!isLiveOwner(library.ownerId) || previewLiveStage() !== 'active')) return null;
  const identity = await db.inspirationLibraryIdentity.findUnique({ where: { id } });
  if (identity?.ownerId !== library.ownerId) return null;
  return db.brandWorkspace.findFirst({
    where: { id: workspaceId, ownerId: library.ownerId }, orderBy: { id: 'asc' }, select: { id: true },
  });
}

export async function automaticSyncAllowed(library: LibraryScope, workspaceId: string) {
  if ((await librarySchedule(library)).mode !== 'automatic') return false;
  return library.kind === 'WORKSPACE' || !!await companyReceiver(prisma, library.id, workspaceId);
}

// The schedule survives a worker restart. Re-read timing, quota and existing
// work under the same advisory lock as a manual click on any brand in the group.
export async function queueDueCompanySync() {
  if (!inspirationEnabled() || contentSyncMode() !== 'automatic') return;
  const id = sharedLibraryId();
  if (!id || !receiverOrigin() || receiveSource('SHARED', id) !== 'publisher') return;
  await prisma.$transaction(async tx => {
    await lockLibrary(tx, id);
    const { revision, policy } = await readOmniSettings(tx);
    if (!policy.receiveEnabled || !policy.autoSync) return;
    const now = new Date();
    const state = await tx.inspirationState.findUnique({ where: { libraryId: id }, select: {
      lastSyncAt: true, lastSyncAttemptAt: true, syncError: true, lastSyncFailedAt: true, activeRelease: true,
    } });
    // A dormant installation may not start its first import by upgrading.
    if (!state && revision === 0) return;
    // A timer may follow a verified manual import, never bootstrap the feed.
    if (id === LIVE_LIBRARY && (!state?.activeRelease || !state.lastSyncAt)) return;
    if (state?.syncError === IMAGE_BATCH_LIMIT_CODE) return;
    const quotaReset = state?.syncError === DAILY_IMAGE_LIMIT_CODE;
    if (quotaReset && (!state.lastSyncFailedAt || chinaDay(state.lastSyncFailedAt) >= chinaDay(now))) return;
    const dueBefore = new Date(+now - policy.intervalMinutes * minute);
    if (!quotaReset && ((state?.lastSyncAt && state.lastSyncAt > dueBefore) ||
        (state?.lastSyncAttemptAt && state.lastSyncAttemptAt > dueBefore))) return;
    const existing = await tx.inspirationLibraryTask.findFirst({
      where: { inspirationLibraryId: id, kind: 'INSPIRATION_SYNC', OR: [
        { status: { in: ['PENDING', 'RUNNING'] } },
        { createdAt: { gt: quotaReset ? new Date(chinaDay(now) + 'T00:00:00+08:00') : dueBefore } },
      ] }, select: { id: true },
    });
    if (existing) return;
    const workspace = await companyReceiver(tx, id);
    if (!workspace) return;
    await tx.inspirationLibraryTask.create({ data: {
      workspaceId: workspace.id, inspirationLibraryId: id, kind: 'INSPIRATION_SYNC',
      expiresAt: new Date(+now + 6 * minute), inputJson: { trigger: 'automatic' },
    } });
  });
}
