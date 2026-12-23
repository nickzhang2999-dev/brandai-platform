import {setTimeout as delay} from 'node:timers/promises';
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
    validate();
    const token = await readOmniSecret(connection.reader).catch(() => null);
    if (!token) throw new PublisherReadError(phase,'http',1,403);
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

async function previewArchiveStorage(bucket:string) {
  const {getEffectiveStorage}=await import('../settings');
  const storage=await getEffectiveStorage();
  if(!storage.configured)throw new Error('Review archive storage is not configured');
  await protectedPreviewArchiveEndpoint(storage.endpoint);
  return {...storage,bucket};
}
