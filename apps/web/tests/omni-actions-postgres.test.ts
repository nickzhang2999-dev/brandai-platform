import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { Prisma, prisma } from '@brandai/db';
import { expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { omniActionScope, queueOmniAction, validateAdminSync } from '@/lib/inspiration/omni-admin-actions';
import { dispatchOmniProbe } from '@/lib/inspiration/omni-probe';
import { queueDueCompanySync } from '@/lib/inspiration/sync-schedule';
import { createInspirationWorker } from '@/lib/inspiration/worker';
import { canonical, sha256 } from '@/lib/inspiration/protocol';
import { readOmniSettings, saveOmniSettings } from '@/lib/omni-policy';
import * as replica from '@/lib/inspiration/replica';
import { InspirationSyncClaimLost } from '@/lib/inspiration/snapshot-tasks';
import { listCases } from '@/lib/inspiration/service';

vi.mock('@/lib/api', async () => ({ ApiException: (await import('@/lib/api-exception')).ApiException }));
const url = process.env.SOL_AGENT_TEST_DB;
it.skipIf(!url)('deduplicates Omni checks, fences a mid-download pause, resumes a new job and honors signed withdrawals while paused', async () => {
  const db = new URL(url!);
  if (url !== process.env.DATABASE_URL || db.hostname !== '127.0.0.1' || db.pathname !== '/sol_agent_test')
    throw new Error('Dedicated loopback Sol database required');
  const workspaceId = randomUUID(), libraryId = randomUUID(), ownerId = randomUUID(), admin = randomUUID();
  const origin = 'https://receiver.example.invalid';
  const recipient = { kind: 'library', origin, library_id: libraryId };
  const envelope = { schema_version: 2, recipient };
  const created_at = '2026-12-16T00:00:00Z';
  const image = await sharp({ create: { width: 3, height: 3, channels: 3, background: '#335577' } }).png().toBuffer();
  const digest = sha256(image), path = 'images/' + digest + '.png';
  const permissions = { analysis: 'allowed', display: 'allowed', export: 'allowed' };
  const item = {
    case_id: 'case', revision: 1, title: '青色样片', summary_zh: '本机测试', brand_or_team: 'Local', review_status: 'approved',
    display_permission: 'allowed', permissions, analysis_version: 'v1', model_version: 'none',
    tags: { industry: ['culture'], medium: ['poster'] },
    sources: [{ source_id: 's1', url: 'https://source.example.invalid/case', display_permission: 'allowed', permissions }],
    images: [{ image_id: 'image', source_id: 's1', path, display_permission: 'allowed', permissions }],
    claims: [{ claim_id: 'claim', kind: 'visual_observation', text: '蓝色方块', source_ids: [], image_ids: ['image'] }],
    editorial: { publication_use_basis: { ...envelope, policy_id: 'local-policy', policy_sha256: 'a'.repeat(64),
      purpose: 'company_internal_inspiration', authorized_at: created_at, source_id: 'potw', asset_id: 'case',
      revision: 1, sha256: digest, input_binding: 'b'.repeat(64), authorization_source: 'operator_policy' } },
  };
  const records = Buffer.from(JSON.stringify({ op: 'upsert', case_id: 'case', revision: 1, case: item, content_hash: sha256(canonical(item)) }) + '\n');
  const keys = generateKeyPairSync('ed25519');
  const files = new Map([['records.jsonl', records], [path, image]]);
  const manifest = { ...envelope, sequence: 1, created_at, release_id: 'r1', kind: 'full', parent_release_id: null,
    taxonomy_version: 'nova-1', records_count: 1, key_id: 'local',
    files: [...files].map(([file, bytes]) => ({ path: file, size: bytes.length, sha256: sha256(bytes) })) };
  const raw = Buffer.from(JSON.stringify({ ...manifest, signature: sign(null, Buffer.from(canonical(manifest)), keys.privateKey).toString('base64') }));
  const routes = new Map([
    ['/withdrawals/latest', Buffer.from(JSON.stringify({ ...envelope, status: 'empty' }))],
    ['/latest', Buffer.from(JSON.stringify({ ...envelope, status: 'published', release: { release_id: 'r1', sequence: 1, manifest_sha256: sha256(raw) } }))],
    ['/releases/r1/manifest', raw],
    ...[...files].map(([file, bytes]) => ['/releases/r1/files/' + file, bytes] as const),
  ]);
  const calls: string[] = [];
  let releaseDownload: (() => void) | undefined;
  const previous = await prisma.appSetting.findUnique({ where: { id: 'singleton' } });
  const server = createServer((req, res) => {
    const route = req.url!, body = routes.get(route);
    if (!body || req.method !== 'GET' || req.headers.authorization !== 'Bearer local-test') {
      res.writeHead(403); res.end(); return;
    }
    calls.push(route);
    if (route.endsWith('/records.jsonl') && !releaseDownload) {
      releaseDownload = () => { res.writeHead(200, { 'Content-Length': body.length }); res.end(body); };
      return;
    }
    res.writeHead(200, { 'Content-Length': body.length }); res.end(body);
  });
  let worker: ReturnType<typeof createInspirationWorker> | undefined;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address() as { port: number };
  try {
    for (const [name, value] of Object.entries({
      ADMIN_EMAILS: '', INSPIRATION_ENABLED: 'true', INSPIRATION_CONTENT_SYNC_MODE: 'automatic',
      INSPIRATION_SHARED_LIBRARY_ID: libraryId, INSPIRATION_RECEIVER_ORIGIN: origin,
      INSPIRATION_SHARED_PUBLISHER_URL: 'http://127.0.0.1:' + addr.port, INSPIRATION_PUBLISHER_URL: '',
      INSPIRATION_SHARED_PUBLISHER_TRANSPORT: 'http', INSPIRATION_READ_TOKEN: 'local-test',
      INSPIRATION_TRUSTED_KEYS_JSON: JSON.stringify({ local: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() }),
      INSPIRATION_SNAPSHOT_V3_ENABLED: 'false', INSPIRATION_DAILY_RECEIPTS_ENABLED: 'false', SOL_OMNI_METHODS_ENABLED: 'false',
    })) vi.stubEnv(name, value);
    const ids = [ownerId, admin];
    await prisma.user.createMany({ data: ids.map(id => ({ id, email: id + '@example.invalid', isAdmin: id === admin })) });
    await prisma.brandWorkspace.create({ data: { id: workspaceId, ownerId, name: '本机隔离测试' } });
    await prisma.inspirationLibraryIdentity.create({ data: { id: libraryId, ownerId } });
    await prisma.inspirationLibrary.create({ data: { id: libraryId, ownerId, kind: 'SHARED' } });
    const { revision } = await readOmniSettings();
    // A platform admin outside the tenant, and a non-admin library owner, are both refused.
    await expect(queueOmniAction(admin, 'probe', revision)).rejects.toMatchObject({ status: 403 });
    await expect(queueOmniAction(ownerId, 'sync', revision)).rejects.toMatchObject({ status: 403 });
    await prisma.membership.create({ data: { workspaceId, userId: admin, role: 'VIEWER' } });
    expect(await omniActionScope(admin)).toMatchObject({ canProbe: true, canSync: true, methodsConfigured: false });
    await expect(queueOmniAction(admin, 'sync', revision + 1)).rejects.toMatchObject({ status: 409 });

    const probes = await Promise.all([queueOmniAction(admin, 'probe', revision), queueOmniAction(admin, 'probe', revision)]);
    expect(probes[0].id).toBe(probes[1].id);
    await Promise.all([1, 2].map(() => dispatchOmniProbe(new AbortController().signal)));
    const task = (id: string) => prisma.inspirationLibraryTask.findUniqueOrThrow({ where: { id } });
    expect(await task(probes[0].id)).toMatchObject({ status: 'SUCCEEDED', resultJson: { publisher: 'connected', methods: 'disabled' } });
    expect(calls).toEqual(['/latest', '/releases/r1/manifest']);
    expect(await prisma.inspirationState.count({ where: { libraryId } })).toBe(0);
    expect(await prisma.inspirationRelease.count({ where: { libraryId } })).toBe(0);

    await prisma.inspirationState.create({ data: { libraryId } });
    const [sync] = await Promise.all([queueOmniAction(admin, 'sync', revision), queueDueCompanySync(), queueDueCompanySync()]);
    const syncCount = () => prisma.inspirationLibraryTask.count({ where: { inspirationLibraryId: libraryId, kind: 'INSPIRATION_SYNC' } });
    expect(await syncCount()).toBe(1);
    expect(await task(sync.id)).toMatchObject({ status: 'PENDING', inputJson: { userId: admin, trigger: 'manual', fromOmniCenter: true } });
    // Only start a real consumer on an exclusive, idle test database.
    expect(await prisma.inspirationChat.count({ where: { status: { in: ['PENDING', 'RUNNING'] } } })).toBe(0);
    expect(await prisma.inspirationLibraryTask.count({ where: { workspaceId: { not: workspaceId }, status: { in: ['PENDING', 'RUNNING'] } } })).toBe(0);
    expect(await prisma.inspirationState.count({ where: { libraryId: { not: libraryId }, library: { kind: 'SHARED' } } })).toBe(0);
    const work = vi.spyOn(replica, 'syncReplica');
    worker = createInspirationWorker();
    await vi.waitFor(() => expect(releaseDownload).toBeDefined(), { timeout: 5_000 });
    const first = work.mock.results[0]!.value;
    expect(await task(sync.id)).toMatchObject({ status: 'RUNNING' });
    const initial = await readOmniSettings();
    const paused = await saveOmniSettings(admin, { revision, policy: { ...initial.policy, receiveEnabled: false } });
    expect(await task(sync.id)).toMatchObject({ status: 'FAILED', resultJson: { failureCode: 'RECEPTION_PAUSED' } });
    // Re-enable before the old network response arrives. Revoked claims must
    // never become valid again, even with an identical endpoint and user.
    const resumed = await saveOmniSettings(admin, { revision: paused.revision, policy: initial.policy });
    releaseDownload!();
    await expect(first).rejects.toBeInstanceOf(InspirationSyncClaimLost);
    expect(calls.filter(url => url.endsWith(path))).toHaveLength(0);
    expect(await prisma.inspirationRelease.count({ where: { libraryId } })).toBe(0);
    await worker.close();
    const fresh = await queueOmniAction(admin, 'sync', resumed.revision);
    expect(fresh.id).not.toBe(sync.id);
    worker = createInspirationWorker();
    await vi.waitFor(async () => expect(await task(fresh.id)).toMatchObject({
      status: 'SUCCEEDED', resultJson: { receipt: { added: 1, updated: 0, removed: 0, source: 'publisher' } },
    }), { timeout: 7_000 });
    expect(calls.filter(url => url.endsWith(path))).toHaveLength(1);
    await worker.close();
    await saveOmniSettings(admin, { revision: resumed.revision, policy: paused.policy });
    expect((await listCases(workspaceId)).cases.map(item => item.title)).toEqual(['青色样片']);
    await queueDueCompanySync();
    expect(await syncCount()).toBe(2);
    const withdrawal = { ...envelope, sequence: 1, created_at, key_id: 'local', case_ids: ['case'] };
    const signature = sign(null, Buffer.from(canonical(withdrawal)), keys.privateKey).toString('base64');
    routes.set('/withdrawals/latest', Buffer.from(JSON.stringify({ ...envelope, withdrawal: { ...withdrawal, signature } })));
    calls.length = 0;
    worker = createInspirationWorker();
    await vi.waitFor(async () => expect((await listCases(workspaceId)).cases).toHaveLength(0), { timeout: 5_000 });
    expect(calls).toEqual(['/withdrawals/latest']);
    expect(await syncCount()).toBe(2);
    await prisma.membership.delete({ where: { userId_workspaceId: { userId: admin, workspaceId } } });
    await expect(validateAdminSync(admin, workspaceId, libraryId)).rejects.toThrow('access changed');
  } finally {
    vi.restoreAllMocks();
    await worker?.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await prisma.inspirationLibraryTask.deleteMany({ where: { workspaceId } });
    const owned = { id: 'singleton', updatedById: admin };
    if (previous) await prisma.appSetting.updateMany({ where: owned, data: {
      updatedById: previous.updatedById, updatedAt: previous.updatedAt,
      omniPolicy: previous.omniPolicy === null ? Prisma.DbNull : previous.omniPolicy as Prisma.InputJsonValue,
    } });
    else await prisma.appSetting.deleteMany({ where: owned });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, admin] } } });
    await prisma.inspirationLibraryIdentity.deleteMany({ where: { id: libraryId } });
    vi.unstubAllEnvs();
  }
}, 20_000);
