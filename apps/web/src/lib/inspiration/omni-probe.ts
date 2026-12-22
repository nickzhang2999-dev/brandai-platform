import { OmniProbeInput, OmniProbeResult } from '@brandai/contracts';
import { prisma } from '@brandai/db';
import { createOmniMethodTool, type OmniScope } from '../sol-omni-methods';
import { boundedBody, inspirationEnabled, receiverOrigin, syncConfig } from './config';
import { sharedLibraryId } from './library';
import type { LibraryScope } from './library-scope';
import { checkedOmniTargets, probeKind } from './omni-admin-actions';
import { Manifest, sha256, verifySigned } from './protocol';
import { assertEnvelopeScope, LibraryRecipient } from './publication-scope';
import { readPublisherPath } from './publisher-fetch';

type Validate = () => Promise<void>;

// Authenticate the recipient and, for nonempty discovery, verify only the
// signed manifest. No package/image/withdrawal import or sync-state update.
export async function probePublisher(library: LibraryScope, signal: AbortSignal, validate: Validate): Promise<OmniProbeResult['publisher']> {
  try {
    const config = syncConfig(library.kind, library.id);
    if (library.kind !== 'SHARED' || !config || !inspirationEnabled()) return 'disabled';
    if (config.transport === 'preview-archive') return 'archive';
    const expected = LibraryRecipient.parse({ kind: 'library', library_id: library.id, origin: receiverOrigin() });
    const snapshot = process.env.INSPIRATION_SNAPSHOT_V3_ENABLED === 'true';
    const prefix = snapshot ? '/snapshots' : '';
    async function read(path: string, phase: 'discovery' | 'manifest', limit: number) {
      await validate();
      signal.throwIfAborted();
      if (config!.transport !== 'http') return readPublisherPath(config!, library.id, path, limit, signal, phase);
      // Exactly one attempt per endpoint on the diagnostic path.
      const response = await fetch(config!.baseUrl + path, {
        method: 'GET', headers: { Authorization: 'Bearer ' + config!.token },
        redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
      });
      if (response.status !== 200 || response.redirected) {
        await response.body?.cancel();
        throw new Error('Unavailable publisher');
      }
      return boundedBody(response, limit);
    }
    const latest = JSON.parse((await read(prefix + '/latest', 'discovery', 65_536)).toString('utf8'));
    const recipient = LibraryRecipient.parse(latest.recipient);
    if (latest.schema_version !== (snapshot ? 3 : 2) || recipient.library_id !== expected.library_id ||
        recipient.origin !== expected.origin) return 'failed';
    if (latest.status === 'empty' && (latest.release === null || (!snapshot && latest.release === undefined))) return 'empty';
    const pointer = latest.release;
    if (latest.status !== 'published' || typeof pointer?.release_id !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(pointer.release_id) ||
        !Number.isSafeInteger(pointer.sequence) || pointer.sequence < 1 ||
        !/^[a-f0-9]{64}$/.test(pointer.manifest_sha256)) return 'failed';
    const raw = await read(prefix + '/releases/' + pointer.release_id + '/manifest', 'manifest', (snapshot ? 1 : 4) * 1024 * 1024);
    if (sha256(raw) !== pointer.manifest_sha256) return 'failed';
    const manifest = snapshot
      ? (await import('./snapshot-protocol')).validateSnapshotManifest(raw, config.keys, expected)
      : verifySigned(Manifest.parse(JSON.parse(raw.toString('utf8'))), config.keys);
    if (!snapshot) assertEnvelopeScope(manifest, library, expected.origin);
    return pointer.release_id === manifest.release_id && pointer.sequence === manifest.sequence ? 'connected' : 'failed';
  } catch { return 'failed'; }
}

export async function probeMethods(scope: OmniScope, signal: AbortSignal, validate: Validate): Promise<OmniProbeResult['methods']> {
  try {
    const reader = createOmniMethodTool({ scope, signal, validateTask: validate, remember: async () => {} });
    const result = await reader.search({ q: '构图' });
    return result.status === 'found' ? 'connected' : result.status === 'empty' ? 'empty' : 'failed';
  } catch { return 'failed'; }
}

const failure = '连接测试未完成，请检查权限与服务配置。';
export async function dispatchOmniProbe(stop: AbortSignal) {
  if (!inspirationEnabled() || stop.aborted) return;
  const libraryId = sharedLibraryId();
  if (!libraryId) return;
  const now = new Date();
  const where = { kind: probeKind, inspirationLibraryId: libraryId };
  await prisma.inspirationLibraryTask.updateMany({
    where: { ...where, status: { in: ['PENDING', 'RUNNING'] }, expiresAt: { lte: now } },
    data: { status: 'FAILED', error: failure },
  });
  const row = await prisma.inspirationLibraryTask.findFirst({
    where: { ...where, status: 'PENDING', expiresAt: { gt: now } }, orderBy: { createdAt: 'asc' },
  });
  if (!row?.expiresAt) return;
  const slot = { ...where, id: row.id, workspaceId: row.workspaceId };
  const claim = await prisma.inspirationLibraryTask.updateMany({
    where: { ...slot, status: 'PENDING', updatedAt: row.updatedAt, expiresAt: { gt: new Date() } },
    data: { status: 'RUNNING', progress: 10 },
  });
  if (!claim.count) return;
  const running = () => ({ ...slot, status: 'RUNNING' as const, expiresAt: { gt: new Date() } });
  try {
    const input = OmniProbeInput.parse(row.inputJson);
    const signal = AbortSignal.any([stop, AbortSignal.timeout(Math.max(1, Math.min(12_000, +row.expiresAt - Date.now())))]);
    const current = async () => {
      signal.throwIfAborted();
      const targets = await checkedOmniTargets(input.userId, row.workspaceId, input.projectId);
      if (!targets || targets.library.id !== libraryId || targets.revision !== input.revision ||
          targets.publisher !== input.publisher || targets.methods !== input.methods ||
          (!input.publisher && !input.methods) || (input.methods && (!input.projectId || !targets.scope)) ||
          !await prisma.inspirationLibraryTask.findFirst({ where: running(), select: { id: true } }))
        throw new Error('Probe scope changed');
      signal.throwIfAborted();
      return targets;
    };
    const targets = await current();
    const validate = async () => { await current(); };
    const [publisher, methods] = await Promise.all([
      input.publisher ? probePublisher(targets.library, signal, validate) : targets.source === 'archive' ? 'archive' : 'disabled',
      input.methods && targets.scope ? probeMethods(targets.scope, signal, validate) : 'disabled',
    ]);
    await validate();
    const resultJson = OmniProbeResult.parse({ publisher, methods });
    const ok = ['connected', 'empty'];
    const passed = (!input.publisher || ok.includes(publisher)) && (!input.methods || ok.includes(methods));
    await prisma.inspirationLibraryTask.updateMany({
      where: running(), data: { status: passed ? 'SUCCEEDED' : 'FAILED', progress: 100, resultJson, error: passed ? null : failure },
    });
  } catch {
    await prisma.inspirationLibraryTask.updateMany({ where: running(), data: { status: 'FAILED', error: failure } });
  }
}

// The regular worker may be busy importing a large snapshot. This short
// read-only queue has a separate timer; claims are one-shot across processes.
export function startOmniProbeWorker() {
  const stop = new AbortController();
  let busy = false;
  const timer = setInterval(() => {
    if (busy || stop.signal.aborted) return;
    busy = true;
    void dispatchOmniProbe(stop.signal).catch(() => console.warn('[omni] connection check unavailable'))
      .finally(() => { busy = false; });
  }, 3_000);
  timer.unref();
  return { close: async () => { clearInterval(timer); stop.abort(); } };
}
