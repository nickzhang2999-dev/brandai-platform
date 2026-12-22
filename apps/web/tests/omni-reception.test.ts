import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { automaticSyncAllowed, librarySchedule, queueDueCompanySync } from '@/lib/inspiration/sync-schedule';
import { DAILY_IMAGE_LIMIT_CODE, IMAGE_BATCH_LIMIT_CODE, inspirationSyncStatus } from '@/lib/inspiration/sync-status';
import { probeMethods, probePublisher } from '@/lib/inspiration/omni-probe';
import { readOmniSettings } from '@/lib/omni-policy';
import { sha256 } from '@/lib/inspiration/protocol';

const f = vi.hoisted(() => ({
  settings: vi.fn(), state: vi.fn(), find: vi.fn(), create: vi.fn(), identity: vi.fn(), lock: vi.fn(),
  workspace: vi.fn(), library: vi.fn(), search: vi.fn(), read: vi.fn(),
}));
vi.mock('@brandai/db', () => {
  const db = {
    appSetting: { findUnique: f.settings }, inspirationState: { findUnique: f.state },
    inspirationLibraryTask: { findFirst: f.find, create: f.create }, inspirationLibraryIdentity: { findUnique: f.identity },
    inspirationLibrary: { findUnique: f.library }, brandWorkspace: { findFirst: f.workspace },
    $executeRaw: f.lock, $transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  return { prisma: db };
});
vi.mock('@/lib/sol-omni-methods', () => ({ createOmniMethodTool: () => ({ search: f.search, read: f.read }) }));
const library = { id: 'active', kind: 'SHARED' as const, ownerId: 'owner', legacyWorkspaceId: null };
const recipient = { origin: 'https://receiver.example.invalid', library_id: library.id, kind: 'library' };
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const validate = vi.fn();
const fakeFetch = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-16T16:01:00Z'));
  for (const [name, value] of Object.entries({
    INSPIRATION_ENABLED: 'true', INSPIRATION_CONTENT_SYNC_MODE: 'automatic',
    INSPIRATION_SHARED_LIBRARY_ID: library.id, INSPIRATION_RECEIVER_ORIGIN: recipient.origin,
    INSPIRATION_SHARED_PUBLISHER_TRANSPORT: 'http', INSPIRATION_SHARED_PUBLISHER_URL: 'https://publisher.invalid',
    INSPIRATION_READ_TOKEN: 'local', INSPIRATION_TRUSTED_KEYS_JSON: '{"local":"test"}',
    INSPIRATION_SNAPSHOT_V3_ENABLED: 'false',
  })) vi.stubEnv(name, value);
  vi.stubGlobal('fetch', fakeFetch);
  f.workspace.mockResolvedValue({ id: 'brand' });
  f.identity.mockResolvedValue({ ownerId: 'owner' });
  f.library.mockResolvedValue({ ...library, owner: { isActive: true } });
  f.state.mockResolvedValue({ lastSyncAt: ago(30) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('automatic Omni intake', () => {
  it('uses the configured interval and keeps private schedules and withdrawal freshness separate', async () => {
    const initial = await readOmniSettings();
    expect(await librarySchedule(library)).toEqual({ mode: 'automatic', intervalMinutes: 30 });
    expect(await librarySchedule({ id: 'private', kind: 'WORKSPACE' })).toEqual({ mode: 'automatic', intervalMinutes: 5 });
    expect(await librarySchedule({ ...library, id: 'old' })).toMatchObject({ mode: 'manual' });
    f.settings.mockResolvedValue({ omniPolicy: { revision: 1, policy: { ...initial.policy, intervalMinutes: 60 } } });
    await queueDueCompanySync();
    expect(f.create).not.toHaveBeenCalled();
    f.state.mockResolvedValue({ lastSyncAt: ago(65), lastSyncAttemptAt: ago(2) });
    await queueDueCompanySync();
    expect(f.create).not.toHaveBeenCalled();
    f.state.mockResolvedValue({ lastSyncAt: ago(65), lastSyncAttemptAt: ago(64) });
    await queueDueCompanySync();
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      workspaceId: 'brand', inspirationLibraryId: library.id, kind: 'INSPIRATION_SYNC', inputJson: { trigger: 'automatic' },
    }) });
    expect(inspirationSyncStatus({ lastSyncAt: ago(44), lastWithdrawalAt: ago(4) }, null, true, true, Date.now(), 'automatic', 60))
      .toMatchObject({ content: { state: 'healthy' }, withdrawals: { state: 'stale' } });
  });
  it('rechecks changed permissions on an already queued job and respects the environment ceiling', async () => {
    const { policy } = await readOmniSettings();
    expect(await automaticSyncAllowed(library, 'brand')).toBe(true);
    f.settings.mockResolvedValue({ omniPolicy: { revision: 2, policy: { ...policy, autoSync: false } } });
    expect(await automaticSyncAllowed(library, 'brand')).toBe(false);
    await queueDueCompanySync();
    f.settings.mockResolvedValue({ omniPolicy: { revision: 3, policy } });
    vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE', 'manual');
    expect(await automaticSyncAllowed(library, 'brand')).toBe(false);
    await queueDueCompanySync();
    vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE', 'automatic');
    f.identity.mockResolvedValue({ ownerId: 'other' });
    expect(await automaticSyncAllowed(library, 'brand')).toBe(false);
    await queueDueCompanySync();
    expect(f.create).not.toHaveBeenCalled();
  });
  it('pauses even overdue automatic jobs and preserves private schedules and withdrawal reporting', async () => {
    const { policy } = await readOmniSettings();
    f.settings.mockResolvedValue({ omniPolicy: { revision: 1, policy: { ...policy, receiveEnabled: false } } });
    f.state.mockResolvedValue({ lastSyncAt: ago(100) });
    await queueDueCompanySync();
    expect(f.create).not.toHaveBeenCalled();
    expect(await automaticSyncAllowed(library, 'brand')).toBe(false);
    expect(await librarySchedule({ kind: 'WORKSPACE', id: 'other' })).toMatchObject({mode: 'automatic'});
    expect(inspirationSyncStatus({ lastSyncAt: ago(100), lastWithdrawalAt: ago(4) }, null, true, true, Date.now(), 'manual'))
      .toMatchObject({ content: { state: 'healthy' }, withdrawals: { state: 'stale' } });
  });
  it('does not duplicate pending work, auto-open a dormant library or bypass a receipt stop', async () => {
    f.state.mockResolvedValueOnce(null).mockResolvedValueOnce({ syncError: IMAGE_BATCH_LIMIT_CODE })
      .mockResolvedValueOnce({ syncError: DAILY_IMAGE_LIMIT_CODE, lastSyncFailedAt: ago(0.5) });
    for (let i = 0; i < 3; i++) await queueDueCompanySync();
    expect(f.find).not.toHaveBeenCalled();
    f.find.mockResolvedValueOnce({ id: 'manual' });
    await queueDueCompanySync();
    expect(f.create).not.toHaveBeenCalled();
    f.state.mockResolvedValue({ syncError: DAILY_IMAGE_LIMIT_CODE, lastSyncFailedAt: ago(2), lastSyncAttemptAt: ago(2) });
    await queueDueCompanySync();
    expect(f.create).toHaveBeenCalledOnce();
  });
});

describe('read-only Omni connection diagnostics', () => {
  const probe = () => probePublisher(library, new AbortController().signal, validate);
  it('never uses a disabled or invalid archive as a live source', async () => {
    vi.stubEnv('INSPIRATION_ENABLED', 'false');
    expect(await probe()).toBe('disabled');
    vi.stubEnv('INSPIRATION_ENABLED', 'true');
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_TRANSPORT', 'preview-archive');
    expect(await probe()).not.toBe('connected');
    await queueDueCompanySync();
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });
  it('distinguishes a bounded empty discovery from a foreign library and a refused request', async () => {
    const empty = { status: 'empty', schema_version: 3, recipient, release: null };
    vi.stubEnv('INSPIRATION_SNAPSHOT_V3_ENABLED', 'true');
    fakeFetch.mockResolvedValueOnce(Response.json(empty))
      .mockResolvedValueOnce(Response.json({ ...empty, recipient: { ...recipient, library_id: 'unauthorized' } }))
      .mockResolvedValueOnce(new Response('private failure', { status: 503 }));
    expect(await probe()).toBe('empty');
    expect(await probe()).toBe('failed');
    expect(await probe()).toBe('failed');
    expect(fakeFetch).toHaveBeenCalledTimes(3);
    expect(fakeFetch).toHaveBeenCalledWith('https://publisher.invalid/snapshots/latest',
      expect.objectContaining({ method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit' }));
  });
  it('declines a matching checksum without a valid signature and rechecks access before the second read', async () => {
    const raw = Buffer.from('{}');
    const latest = { schema_version: 2, recipient, status: 'published', release: { release_id: 'r1', sequence: 1, manifest_sha256: sha256(raw) } };
    fakeFetch.mockResolvedValueOnce(Response.json(latest)).mockResolvedValueOnce(new Response(raw)).mockResolvedValueOnce(Response.json(latest));
    expect(await probe()).toBe('failed');
    validate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    expect(await probe()).toBe('failed');
    expect(fakeFetch).toHaveBeenCalledTimes(3);
  });
  it('never uses method details or sends project data in the search', async () => {
    f.search.mockResolvedValueOnce({ status: 'found' }).mockResolvedValueOnce({ status: 'empty' })
      .mockResolvedValueOnce({ status: 'denied' }).mockRejectedValueOnce(new Error('secret exception'));
    const scope = { userId: 'actor', workspaceId: 'brand', projectId: 'private-project-id' };
    for (const expected of ['connected', 'empty', 'failed', 'failed'])
      expect(await probeMethods(scope, new AbortController().signal, validate)).toBe(expected);
    expect(f.search.mock.calls).toEqual(Array(4).fill([{ q: '构图' }]));
    expect(f.read).not.toHaveBeenCalled();
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});
