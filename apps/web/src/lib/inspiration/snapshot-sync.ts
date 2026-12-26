import {randomUUID} from 'node:crypto';
import {PublisherReadError,readPublisherPath,type PublisherPhase} from './publisher-fetch';
import {prisma} from '@brandai/db';
import type {LibraryScope} from './library-scope';
import {receiverOrigin,syncConfig,type PublisherConnection} from './config';
import {canonical,sha256} from './protocol';
import {LibraryRecipient} from './publication-scope';
import {createSnapshotImport,syncSnapshotTick} from './snapshot-import';
import {validateSnapshotManifest} from './snapshot-protocol';
import { SnapshotStopped,type SnapshotProgress } from './snapshot-tasks';
import { snapshotInitializationPolicy } from './daily-receipts';

export type SnapshotContinuation={sessionId?:string;workerId?:string;beforeFetch?:()=>Promise<void>;onSession?:(sessionId:string)=>Promise<void>;
  onProgress?:(progress:SnapshotProgress)=>Promise<void>};

function requireArchivePin(connection:PublisherConnection, releaseId:string, manifestSha256:string) {
  if(connection.transport==='preview-archive' && (connection.archive.releaseId!==releaseId ||
      connection.archive.manifestSha256!==manifestSha256))throw new Error('Approved preview archive does not match snapshot');
}

export async function synchronizeSnapshot(library:LibraryScope,signal:AbortSignal,beforeImport:()=>Promise<void>,continuation:SnapshotContinuation={}) {
  const config=syncConfig(library.kind,library.id);if(!config)throw new Error('Publisher is not configured');
  const fetchPath=async(path:string,max:number,phase:PublisherPhase,heartbeat?:()=>Promise<void>)=>{
    await continuation.beforeFetch?.();
    try { return await readPublisherPath(config,library.id,path,max,signal,phase,heartbeat); }
    catch(error) {
      if(config.transport==='live' && (phase==='part'||phase==='object'||phase==='manifest') &&
          error instanceof PublisherReadError && (error.status===404||error.status===410))
        throw new SnapshotStopped('SNAPSHOT_REPLACED');
      throw error;
    }
  };
  let session=continuation.sessionId?await prisma.inspirationSnapshotImport.findUnique({where:{id:continuation.sessionId}}):null;
  if(continuation.sessionId&&(!session||session.libraryId!==library.id))throw new Error('snapshot_import_scope_mismatch');
  const discover=async()=>{
    const latest=JSON.parse((await fetchPath('/snapshots/latest',65536,'discovery')).toString('utf8'));
    const recipient=LibraryRecipient.parse(latest.recipient);
    if(latest.schema_version!==3||recipient.library_id!==library.id||recipient.origin!==receiverOrigin())throw new Error('Publication recipient mismatch');
    if(latest.status==='empty'&&latest.release===null)return null;
    const pointer=latest.release;
    if(latest.status!=='published'||!pointer||typeof pointer.release_id!=='string'||! /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(pointer.release_id)||
        !Number.isSafeInteger(pointer.sequence)||pointer.sequence<1||typeof pointer.manifest_sha256!=='string'||
        ! /^[a-f0-9]{64}$/.test(pointer.manifest_sha256))throw new Error('Invalid snapshot discovery');
    requireArchivePin(config,pointer.release_id,pointer.manifest_sha256);
    return {releaseId:String(pointer.release_id),hash:String(pointer.manifest_sha256),sequence:Number(pointer.sequence)};
  };
  if(!session) {
    const pointer=await discover();
    if(!pointer)return null;
    const raw=await fetchPath(`/snapshots/releases/${pointer.releaseId}/manifest`,1024*1024,'manifest');
    if(sha256(raw)!==pointer.hash)throw new Error('Snapshot discovery checksum mismatch');
    const state=await prisma.inspirationState.findUnique({where:{libraryId:library.id},select:{releaseSequence:true}});
    if(state&&pointer.sequence<state.releaseSequence)throw new Error('Release rollback');
    session=await createSnapshotImport(library,raw,config.keys);
    if(session.sequence!==pointer.sequence||session.releaseId!==pointer.releaseId)throw new Error('Snapshot discovery identity mismatch');
  }
  // A durable session pins content, not trust. Keys and recipient configuration
  // may have changed between worker ticks, so never reuse a prior validation.
  const pinned=session;
  const assertCurrentTrust=()=>{
    const current=syncConfig(library.kind,library.id);
    if(!current)throw new Error('Publisher is not configured');
    requireArchivePin(current,pinned.releaseId,pinned.rootHash);
    const raw=Buffer.from(canonical(pinned.manifest)+'\n');
    if(sha256(raw)!==pinned.rootHash)throw new Error('Snapshot pinned root checksum mismatch');
    const recipient=LibraryRecipient.parse({kind:'library',library_id:library.id,origin:receiverOrigin()});
    const manifest=validateSnapshotManifest(raw,current.keys,recipient);
    if(manifest.release_id!==pinned.releaseId||manifest.sequence!==pinned.sequence)throw new Error('Snapshot pinned identity mismatch');
    return manifest;
  };
  const manifest=assertCurrentTrust();
  const verifySource=async()=>{
    const latest=await discover();
    if(!latest || latest.releaseId!==pinned.releaseId || latest.sequence!==pinned.sequence || latest.hash!==pinned.rootHash)
      throw new SnapshotStopped('SNAPSHOT_REPLACED');
  };
  // The preview's first live installation has a separate, explicitly approved
  // inventory. Never spend hours downloading it against an old archive grant.
  const verifyInitialization=async()=>{
    if(config.transport!=='live'||pinned.status==='ACTIVE')return;
    const state=await prisma.inspirationState.findUnique({where:{libraryId:library.id},select:{activeRelease:true}});
    if(!state?.activeRelease){
      const policy=await prisma.inspirationDailyPolicy.findUnique({where:{ownerId:library.ownerId},select:{target:true}});
      let grant;
      try{grant=snapshotInitializationPolicy();}catch{throw new SnapshotStopped('SNAPSHOT_INITIALIZATION');}
      if(!policy || !grant || grant.ownerId!==library.ownerId || grant.libraryId!==library.id ||
          grant.releaseId!==pinned.releaseId || grant.maxImages!==manifest.image_count)
        throw new SnapshotStopped('SNAPSHOT_INITIALIZATION');
    }
  };
  await verifyInitialization();
  await continuation.onSession?.(session.id);
  const base=`/snapshots/releases/${encodeURIComponent(session.releaseId)}`;
  const result=await syncSnapshotTick(library,{sessionId:session.id,workerId:continuation.workerId??randomUUID(),signal,
    fetchPart:(hash,max,heartbeat)=>fetchPath(`${base}/parts/${hash}`,max,'part',heartbeat),
    fetchObject:(hash,max,heartbeat)=>fetchPath(`${base}/objects/${hash}`,max,'object',heartbeat),
    onProgress:async progress=>{await beforeImport();await continuation.onProgress?.(progress);},
    verifySource:config.transport==='live'?verifySource:undefined,
    beforeActivate:async()=>{signal.throwIfAborted();await beforeImport();await verifyInitialization();assertCurrentTrust();}});
  if(['FAILED_VALIDATION','CANCELLED'].includes(result.status))throw new Error('snapshot_validation_failed');
  return result;
}
