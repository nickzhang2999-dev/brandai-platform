import { dataScope } from '../../../runtime-data-scope.mjs';
import { z } from 'zod';
import type { ObjectStorageReader } from '../s3';
import { previewArchiveScope } from './preview-archive-scope';
import { ARCHIVE_LIBRARY, hasLivePublisherSettings, LIVE_LIBRARY } from './preview-libraries';
import { livePublisher, type LivePublisher } from './live-publisher';

export const inspirationEnabled = () => process.env.INSPIRATION_ENABLED === 'true';
// Defaults retain the trial profile. Operator overrides stay within A's signed
// 512 MiB package contract; an invalid override fails closed before downloads.
export function syncSizeLimits() {
  const mib = (name: string, fallback: number) => {
    const value = process.env[name]?.trim();
    if (!value) return fallback;
    if (!/^[1-9]\d*$/.test(value) || Number(value) > 512) throw new Error('Invalid inspiration size limits');
    return Number(value);
  };
  const packageMiB = mib('INSPIRATION_MAX_PACKAGE_MIB', 128);
  const syncMiB = mib('INSPIRATION_MAX_SYNC_MIB', 256);
  if (packageMiB > syncMiB) throw new Error('Invalid inspiration size limits');
  return {packageBytes: packageMiB * 1024 * 1024, syncBytes: syncMiB * 1024 * 1024};
}
// Omission retains existing installations; an unknown explicit value never
// silently enables unattended content imports.
export function contentSyncMode(): 'manual' | 'automatic' {
  const value = process.env.INSPIRATION_CONTENT_SYNC_MODE?.trim();
  return !value || value === 'automatic' ? 'automatic' : 'manual';
}
export function receiverOrigin(): string | null {
  const value = process.env.INSPIRATION_RECEIVER_ORIGIN?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value ? value : null;
  } catch { return null; }
}
type LibraryKind = 'WORKSPACE'|'SHARED';
export type PublisherConnection =
  | LivePublisher
  | { transport:'http'; baseUrl:string; token:string; keys:Record<string,string> }
  | { transport:'storage'; libraryId:string; storage:ObjectStorageReader; keys:Record<string,string> }
  | { transport:'preview-archive'; archive:ReturnType<typeof previewArchiveScope>; keys:Record<string,string> };

const StoragePublisher = z.object({
  endpoint:z.string().url().max(2048),
  bucket:z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  region:z.string().regex(/^[A-Za-z0-9-]{1,64}$/).default('us-east-1'),
  accessKey:z.string().min(1).max(512),
  secretKey:z.string().min(1).max(1024),
  forcePathStyle:z.boolean().default(true),
}).strict();

function readStoragePublisher(raw:string):ObjectStorageReader {
  try {
    const storage = StoragePublisher.parse(JSON.parse(raw));
    const url = new URL(storage.endpoint);
    const internal = ['minio','127.0.0.1','[::1]'].includes(url.hostname);
    if ((url.protocol!=='https:'&&!(internal&&url.protocol==='http:'))||url.username||url.password||
        url.search||url.hash||url.pathname!=='/') throw new Error();
    return storage;
  } catch {
    throw new Error('Invalid publisher storage settings');
  }
}

export function syncConfig(kind:LibraryKind='WORKSPACE', libraryId?:string):PublisherConnection|null {
  // Resolve the dedicated reader before touching the legacy credential or
  // trust set. Never retry an unknown shared library with a different reader.
  if (libraryId === LIVE_LIBRARY) return kind === 'SHARED' ? livePublisher() : null;
  if (kind === 'SHARED' && hasLivePublisherSettings() &&
      (libraryId !== ARCHIVE_LIBRARY || process.env.INSPIRATION_SHARED_PUBLISHER_TRANSPORT !== 'preview-archive')) return null;
  const value = (kind==='SHARED'?process.env.INSPIRATION_SHARED_PUBLISHER_URL:process.env.INSPIRATION_PUBLISHER_URL)?.trim();
  const token = process.env.INSPIRATION_READ_TOKEN?.trim();
  const keys = JSON.parse(process.env.INSPIRATION_TRUSTED_KEYS_JSON || '{}') as Record<string,string>;
  const transport = kind==='SHARED' ? process.env.INSPIRATION_SHARED_PUBLISHER_TRANSPORT?.trim() : undefined;
  if (transport === 'preview-archive') {
    const archive = previewArchiveScope();
    if (value || process.env.INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG?.trim())
      throw new Error('Isolated preview archive cannot use another publisher connection');
    if ((libraryId && libraryId !== archive.libraryId) || !Object.keys(keys).length) return null;
    return { transport:'preview-archive', archive, keys };
  }
  if (transport === 'storage') {
    const configuredId = process.env.INSPIRATION_SHARED_LIBRARY_ID?.trim();
    if (value || !dataScope() || process.env.INSPIRATION_SNAPSHOT_V3_ENABLED !== 'true' ||
        !configuredId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(configuredId) || !receiverOrigin())
      throw new Error('Invalid publisher storage configuration');
    const settings = process.env.INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG?.trim();
    if (!settings || (libraryId && configuredId !== libraryId) || !Object.keys(keys).length) return null;
    return { transport:'storage', libraryId:configuredId, storage:readStoragePublisher(settings), keys };
  }
  if (transport && transport !== 'http') throw new Error('Invalid publisher transport');
  if (!value || !token || !Object.keys(keys).length) return null;
  const url = new URL(value);
  // Only explicit operator configuration; HTTP is restricted to a local SSH forward.
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('Invalid publisher configuration');
  return { transport:'http', baseUrl:url.toString().replace(/\/+$/,''), token, keys };
}
export function syncConfigured(kind:LibraryKind='WORKSPACE', libraryId?:string) { try { return !!syncConfig(kind,libraryId); } catch { return false; } }
/** Expose only the verified transport category, never endpoints, pins or keys. */
export function receiveSource(kind:LibraryKind, libraryId:string) {
  try {
    const connection = syncConfig(kind, libraryId);
    return !connection ? 'unconfigured' as const : connection.transport === 'preview-archive' ? 'archive' as const : 'publisher' as const;
  } catch { return 'unconfigured' as const; }
}
export async function boundedBody(response: Response, max: number, options?:{readErrorBody?:boolean}): Promise<Buffer> {
  if ((!response.ok && !options?.readErrorBody) || !response.body) { await response.body?.cancel(); throw new Error(`Upstream unavailable (${response.status})`); }
  const declared = Number(response.headers.get('content-length') || '0'); if (declared > max) { await response.body.cancel(); throw new Error('Upstream body too large'); }
  const reader=response.body.getReader(), chunks: Uint8Array[]=[]; let size=0;
  try { while(true) { const {done,value}=await reader.read(); if(done) break; size+=value.byteLength; if(size>max) throw new Error('Upstream body too large'); chunks.push(value); } return Buffer.concat(chunks); }
  finally { await reader.cancel().catch(()=>undefined); reader.releaseLock(); }
}
