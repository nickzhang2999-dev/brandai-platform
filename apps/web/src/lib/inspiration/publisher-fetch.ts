import {setTimeout as delay} from 'node:timers/promises';
import { INSPIRATION_SNAPSHOT_LIMITS } from '@brandai/contracts';
import {boundedBody,type PublisherConnection} from './config';
import { protectedPreviewArchiveEndpoint } from './preview-archive-scope';
import { isCurrentOmniReader, readOmniSecret } from '../sol-omni-reader';
import { livePublisher } from './live-publisher';
import { previewLiveStage } from './preview-libraries';

export type PublisherPhase='withdrawals'|'discovery'|'manifest'|'part'|'object';
export class PublisherReadError extends Error {
  constructor(readonly phase:PublisherPhase,readonly reason:'network'|'timeout'|'http'|'body',readonly attempts:number,readonly status?:number) {
    super('publisher_read_failed');this.name='PublisherReadError';
  }
}
// Read-only requests only. Never include remote URLs, bodies or credentials in
// errors. A retry repeats the same pinned object; validation stays at the caller.
export async function readPublisher(url:string,token:string,max:number,signal:AbortSignal,phase:PublisherPhase,validate?:()=>void):Promise<Buffer> {
  for(let attempt=1;attempt<=3;attempt++) {
    signal.throwIfAborted();
    validate?.();
    const timeout=AbortSignal.timeout(15000),combined=AbortSignal.any([signal,timeout]);
    let response:Response|undefined,reason:'network'|'timeout'|'http'|'body'='network',retry=false;
    try {
      response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},redirect:'error',signal:combined,cache:'no-store'});
      if(!response.ok) {
        reason='http';retry=[500,502,503,504].includes(response.status);
        await response.body?.cancel();
        throw new PublisherReadError(phase,reason,attempt,response.status);
      }
      reason='body';
      const raw = await boundedBody(response,max);
      validate?.();
      return raw;
    } catch(error) {
      signal.throwIfAborted();
      if(timeout.aborted){reason='timeout';retry=true;}
      else if(error instanceof TypeError){reason='network';retry=true;}
      if(!retry||attempt===3)throw new PublisherReadError(phase,reason,attempt,response?.status);
      await delay(attempt*500,undefined,{signal});
    }
  }
  throw new PublisherReadError(phase,'network',3);
}

const storagePaths: Record<PublisherPhase,RegExp> = {
  withdrawals: /^\/withdrawals\/latest$/,
  discovery: /^\/snapshots\/latest$/,
  manifest: /^\/snapshots\/releases\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/manifest$/,
  part: /^\/snapshots\/releases\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/parts\/[a-f0-9]{64}$/,
  object: /^\/snapshots\/releases\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/objects\/[a-f0-9]{64}$/,
};

export async function readPublisherPath(
  connection: PublisherConnection, libraryId:string, path:string, max:number, signal:AbortSignal, phase:PublisherPhase,
  heartbeat?: () => Promise<void>,
):Promise<Buffer> {
  if(connection.transport==='http') return readPublisher(connection.baseUrl+path,connection.token,max,signal,phase);
  if (connection.transport === 'live') {
    // Only the normal worker can open the case reader. A rollback keeps the
    // withdrawal feed alive, but cannot continue an old content transfer.
    const validate = () => {
      const current = livePublisher();
      if (!current || !isCurrentOmniReader(connection.reader) || current.libraryId !== libraryId || !storagePaths[phase].test(path) ||
          current.baseUrl !== connection.baseUrl || current.reader.file !== connection.reader.file ||
          current.reader.sha !== connection.reader.sha || JSON.stringify(current.keys) !== JSON.stringify(connection.keys) ||
          (previewLiveStage() === 'archive' && phase !== 'withdrawals')) throw new PublisherReadError(phase,'http',1,403);
    };
    const authorize = async () => {
      validate();
      const token = await readOmniSecret(connection.reader).catch(() => null);
      if (!token) throw new PublisherReadError(phase,'http',1,403);
      validate();
      return token;
    };
    if (phase === 'part' || phase === 'object') {
      return readLivePayload(connection.baseUrl + path, phase, max, signal, authorize, heartbeat);
    }
    const token = await authorize();
    return readPublisher(connection.baseUrl + path, token, max, signal, phase, validate);
  }
  const archive=connection.transport==='preview-archive' ? connection.archive : undefined;
  const configuredLibrary=connection.transport==='preview-archive' ? connection.archive.libraryId : connection.libraryId;
  if(configuredLibrary!==libraryId || !storagePaths[phase].test(path) ||
    (archive&&phase!=='withdrawals'&&phase!=='discovery'&&!path.startsWith(`/snapshots/releases/${archive.releaseId}/`)))
    throw new PublisherReadError(phase,'http',1,404);
  signal.throwIfAborted();
  const timeout=AbortSignal.timeout(15000),combined=AbortSignal.any([signal,timeout]);
  try {
    const {getObjectStream}=await import('../s3');
    const storage=connection.transport==='storage' ? connection.storage : await previewArchiveStorage(connection.archive.bucket);
    const prefix=archive?.objectPrefix ?? 'inspiration-publisher/'+libraryId;
    const {body,contentLength}=await getObjectStream(prefix+path,combined,storage);
    const abortStream=()=>body.destroy();
    combined.addEventListener('abort',abortStream,{once:true});
    try {
      combined.throwIfAborted();
      if(contentLength!==undefined&&contentLength>max)throw new PublisherReadError(phase,'body',1);
      const chunks:Buffer[]=[];
      let size=0;
      for await(const chunk of body) {
        const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
        size+=bytes.length;
        if(size>max)throw new PublisherReadError(phase,'body',1);
        chunks.push(bytes);
      }
      combined.throwIfAborted();
      return Buffer.concat(chunks,size);
    }finally{
      combined.removeEventListener('abort',abortStream);
      body.destroy();
    }
  } catch(error) {
    signal.throwIfAborted();
    if(timeout.aborted)throw new PublisherReadError(phase,'timeout',1);
    if(error instanceof PublisherReadError)throw error;
    const metadata=(error as {$metadata?:{httpStatusCode?:number;attempts?:number}})?.$metadata;
    const status=metadata?.httpStatusCode;
    throw new PublisherReadError(phase,status?'http':'network',metadata?.attempts??1,status);
  }
}

// Only signed v3 parts and images have an exact size and an immutable path.
// Keep a partial body in this invocation only. No bytes become durable until
// the caller verifies the full digest and the part contents or decoded image.
async function readLivePayload(
  url: string, phase: 'part' | 'object', size: number, signal: AbortSignal,
  authorize: () => Promise<string>, heartbeat?: () => Promise<void>,
) {
  const cap = phase === 'part' ? INSPIRATION_SNAPSHOT_LIMITS.partBytes : INSPIRATION_SNAPSHOT_LIMITS.objectBytes;
  if (!Number.isSafeInteger(size) || size < 1 || size > cap) throw new PublisherReadError(phase, 'body', 1);
  // Distinguish an idle socket from a slow but advancing download. All
  // attempts share a bounded wall clock, even if the peer trickles bytes.
  const until = Date.now() + 30_000 + Math.ceil(size / 16_384) * 1000;
  const data = Buffer.alloc(size);
  let received = 0, checked = Date.now();
  for (let attempt = 1; attempt <= 3; attempt++) {
    signal.throwIfAborted();
    if (attempt > 1) await heartbeat?.();
    const token = await authorize();
    signal.throwIfAborted();
    if (Date.now() >= until) throw new PublisherReadError(phase, 'timeout', attempt);
    if (received === size) received = 0; // failed before EOF
    const timeout = new AbortController();
    const combined = AbortSignal.any([signal, timeout.signal]);
    const arm = () => setTimeout(() => timeout.abort(), Math.min(15_000, until - Date.now()));
    let timer = arm();
    let response: Response | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const stop = () => { void reader?.cancel().catch(() => {}); };
    combined.addEventListener('abort', stop, {once: true});
    let checking = false;
    try {
      response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + token, 'Accept-Encoding': 'identity',
          ...(received ? { Range: 'bytes=' + received + '-' } : {}) },
        redirect: 'error', credentials: 'omit', cache: 'no-store', signal: combined,
      });
      const { status, headers } = response;
      const range = headers.get('content-range');
      if (!response.ok) throw new PublisherReadError(phase, 'http', attempt, status);
      if (status === 200 && range === null) received = 0; // Range ignored, replace the prefix
      else if (status !== 206 || !received || range !== 'bytes ' + received + '-' + (size - 1) + '/' + size)
        throw new PublisherReadError(phase, 'body', attempt, status);
      if (!response.body || response.redirected || (headers.get('content-encoding') ?? 'identity') !== 'identity' ||
          (headers.has('content-length') && headers.get('content-length') !== String(size - received))) {
        throw new PublisherReadError(phase, 'body', attempt, status);
      }
      reader = response.body.getReader();
      while (true) {
        combined.throwIfAborted();
        const { done, value } = await reader.read();
        combined.throwIfAborted();
        if (done) break;
        if (!value.byteLength) continue;
        if (value.byteLength > size - received) throw new PublisherReadError(phase, 'body', attempt, status);
        data.set(value, received);
        received += value.byteLength;
        clearTimeout(timer);
        timer = arm();
        if (Date.now() - checked >= 10_000) {
          checking = true;
          await heartbeat?.();
          await authorize();
          checking = false;
          checked = Date.now();
        }
      }
      if (received !== size) throw new PublisherReadError(phase, 'network', attempt, status);
      checking = true;
      await authorize();
      combined.throwIfAborted();
      return data;
    } catch (error) {
      signal.throwIfAborted();
      if (checking) throw error;
      const failure = timeout.signal.aborted ? new PublisherReadError(phase, 'timeout', attempt, response?.status)
        : error instanceof PublisherReadError ? error : new PublisherReadError(phase, 'network', attempt, response?.status);
      if (attempt === 3 || Date.now() >= until || failure.reason === 'body' ||
          (failure.reason === 'http' && ![500, 502, 503, 504].includes(failure.status ?? 0))) throw failure;
    } finally {
      clearTimeout(timer);
      combined.removeEventListener('abort', stop);
      if (reader) {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      } else await response?.body?.cancel().catch(() => {});
    }
    await delay(attempt * 500, undefined, { signal });
  }
  throw new PublisherReadError(phase, 'network', 3);
}

async function previewArchiveStorage(bucket:string) {
  const {getEffectiveStorage}=await import('../settings');
  const storage=await getEffectiveStorage();
  if(!storage.configured)throw new Error('Review archive storage is not configured');
  await protectedPreviewArchiveEndpoint(storage.endpoint);
  return {...storage,bucket};
}
