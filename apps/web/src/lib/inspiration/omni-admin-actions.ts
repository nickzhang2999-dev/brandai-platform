import { prisma } from '@brandai/db';
import { ApiException } from '../api-exception';
import { readOmniSettings } from '../omni-policy';
import { omniMethodsEnabled, omniProbeEnabled, type OmniScope } from '../sol-omni-methods';
import { setupPublisherId, LIVE_LIBRARY, isLiveOwner } from './preview-libraries';
import { inspirationEnabled, receiveSource, receiverOrigin } from './config';
import { sharedLibraryId } from './library';
import { queueManualSync } from './manual-sync';
import { lockLibrary } from './replica';

export const probeKind = 'OMNI_CONNECTION_TEST';
const unavailable = () => new ApiException(403, '当前账号无法管理这个公司灵感库。');
const stale = () => new ApiException(409, 'Omni 设置或接收范围已变化，请刷新后重新确认。');

async function activeAdmin(userId: string) {
  const { isAdminUser } = await import('../admin');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, isActive: true } });
  return !!user?.isActive && isAdminUser(userId, user.email);
}

// The caller must be an administrator AND a member of a brand using the
// configured company library. No tenant or project identifier comes from the UI.
async function receiver(userId: string, expectedWorkspace?: string, setup = false) {
  const id = setup ? setupPublisherId() : sharedLibraryId();
  if (!id || !await activeAdmin(userId)) return null;
  const library = await prisma.inspirationLibrary.findUnique({
    where: { id }, select: { kind: true, ownerId: true, owner: { select: { isActive: true } } },
  });
  if (library?.kind !== 'SHARED' || !library.owner.isActive) return null;
  if (id === LIVE_LIBRARY && !isLiveOwner(library.ownerId)) return null;
  const byOwner = { ownerId: library.ownerId,
    ...(library.ownerId !== userId && { memberships: { some: { userId } } }) };
  const preferred = expectedWorkspace || process.env.DEEPFLARE_V2_WORKSPACE_IDS?.trim();
  const pinned = preferred && !preferred.includes(',') ? await prisma.brandWorkspace.findFirst({
    where: { ...byOwner, id: preferred }, select: { id: true },
  }) : null;
  if (expectedWorkspace && !pinned) return null;
  const workspace = pinned ?? await prisma.brandWorkspace.findFirst({
    where: byOwner, select: { id: true }, orderBy: { id: 'asc' },
  });
  if (!workspace) return null;
  const current = { id, kind: library.kind, ownerId: library.ownerId, legacyWorkspaceId: null };
  // Use the very same role and immutable-recipient gate for the settings
  // readback, admission and each worker check before external I/O.
  const { requireLibraryReceiver } = await import('./access');
  try {
    await requireLibraryReceiver(current, workspace.id, userId);
  } catch (error) {
    if (error instanceof Error && error.message === 'Library receiver access changed') return null;
    throw error;
  }
  return { workspaceId: workspace.id, library: current };
}

// A health check uses one fixed catalog term and optionally its first versioned
// detail. Keep the same pilot, workspace and active project access checks
// as the normal read path, even though no project data leaves DeepFlare.
async function methodScope(workspaceId: string, projectId?: string): Promise<OmniScope | null> {
  const userId = process.env.SOL_PILOT_USER_ID;
  if (!userId || (process.env.SOL_OMNI_METHODS_ENABLED !== 'true' && process.env.SOL_OMNI_METHODS_PROBE_ENABLED !== 'true') ||
      workspaceId !== process.env.DEEPFLARE_V2_WORKSPACE_IDS?.trim()) return null;
  const pilot = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true } });
  if (!pilot?.isActive) return null;
  const project = await prisma.project.findFirst({
    where: { id: projectId, archivedAt: null, workspaceId, workspace: { OR: [
      { ownerId: userId }, { memberships: { some: { userId, role: { in: ['OWNER', 'EDITOR'] } } } },
    ] } }, select: { id: true }, orderBy: { id: 'asc' },
  });
  if (!project) return null;
  const scope = { workspaceId, userId, projectId: project.id };
  return omniProbeEnabled(scope) ? scope : null;
}

export async function canManageReception(userId: string, libraryId: string, workspaceId?: string, setup = false) {
  return inspirationEnabled() && !!receiverOrigin() && (setup ? setupPublisherId() : sharedLibraryId()) === libraryId &&
    receiveSource('SHARED', libraryId) === 'publisher' && !!await receiver(userId, workspaceId, setup);
}

export async function validateAdminSync(userId: string, workspaceId: string, libraryId: string) {
  if (!await canManageReception(userId, libraryId, workspaceId, libraryId === setupPublisherId()))
    throw new Error('Library receiver access changed');
}

export async function checkedOmniTargets(userId: string, workspaceId?: string, projectId?: string, setup = false) {
  const current = await receiver(userId, workspaceId, setup);
  if (!current) return null;
  const { library } = current;
  const { revision, policy } = await readOmniSettings();
  const source = receiveSource('SHARED', library.id);
  const publisher = inspirationEnabled() && source === 'publisher' && !!receiverOrigin();
  const scope = setup ? null : await methodScope(current.workspaceId, projectId);
  const methods = inspirationEnabled() && policy.allowSearch && !!scope;
  return { ...current, revision, scope, source, publisher, methods, allowRead: policy.allowRead };
}

export async function omniActionScope(userId: string, setup = false) {
  const targets = await checkedOmniTargets(userId, undefined, undefined, setup);
  if (!targets) return null;
  const { workspaceId, library, scope, publisher, methods } = targets;
  return { workspaceId, libraryId: library.id, canSync: publisher,
    canProbe: publisher || methods, methodsConfigured: !!scope && omniMethodsEnabled(scope),
    probeOnly: !!scope && !omniMethodsEnabled(scope) };
}

export async function queueOmniAction(userId: string, action: 'probe' | 'sync', revision: number, setup = false) {
  const targets = await checkedOmniTargets(userId, undefined, undefined, setup);
  if (!targets) throw unavailable();
  const { workspaceId, library, scope, publisher, methods } = targets;
  if (revision !== targets.revision) throw stale();
  if (!publisher && (action === 'sync' || !methods))
    throw new ApiException(409, '当前没有已授权的实时连接，请核对部署配置。');
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '450ms'`;
    await lockLibrary(tx, library.id);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('app-settings:omni'))`;
    if ((await readOmniSettings(tx)).revision !== revision || library.id !== (setup ? setupPublisherId() : sharedLibraryId())) throw stale();
    if (action === 'sync') {
      const task = await queueManualSync(tx, library, workspaceId, userId, true);
      return { id: task.id, status: task.status };
    }
    const now = new Date();
    const where = { inspirationLibraryId: library.id, kind: probeKind };
    const active = await tx.inspirationLibraryTask.findFirst({ where: {
      ...where, status: { in: ['PENDING', 'RUNNING'] }, expiresAt: { gt: now },
    } });
    if (active) {
      if (active.workspaceId !== workspaceId || (active.inputJson as {revision?: number})?.revision !== revision)
        throw new ApiException(409, '已有连接测试正在进行，请稍后再试。');
      return { id: active.id, status: active.status };
    }
    const recent = await tx.inspirationLibraryTask.count({ where: {
      ...where, createdAt: { gt: new Date(+now - 10_000) },
    } });
    if (recent) throw new ApiException(429, '刚刚测试过连接，请 10 秒后再试。');
    const inputJson = { userId, revision, publisher, methods, ...(methods && scope && { projectId: scope.projectId }) };
    return tx.inspirationLibraryTask.create({ data: {
      kind: probeKind, workspaceId, inspirationLibraryId: library.id,
      expiresAt: new Date(+now + 45_000), inputJson,
    }, select: { id: true, status: true } });
  }, { maxWait: 400, timeout: 1_500 });
}
