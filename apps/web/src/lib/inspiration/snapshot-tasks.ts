import type { ReceiptBase } from './snapshot-receipt';
import { OmniTransferProgress } from '@brandai/contracts';
export const SNAPSHOT_INTENT_MS=24*60*60_000;
export const snapshotStops={
  SNAPSHOT_INITIALIZATION:'请管理员核对首批接收的公司、灵感库、版本、图片数和接收额度。已有内容保留。',
  SNAPSHOT_REPLACED:'本批已变化或暂时不可用，未启用。请核对最新清单后重新接收。已有内容保留。',
} as const;
export class SnapshotStopped extends Error {
  constructor(readonly code:keyof typeof snapshotStops){super(snapshotStops[code]);}
}
export type SnapshotProgress = {
  parts:number; totalParts:number; images?:number; totalImages:number;
  capacity?:{required:number;limit:number};
};

// The task result is internal JSON. Never copy arbitrary provider text, IDs
// or byte buffers into either the user view or the administrator dashboard.
function readProgress(result:unknown, libraryId:string) {
  if (!result || typeof result!=='object' || !('libraryId' in result) || result.libraryId!==libraryId ||
      !('progress' in result) || !result.progress || typeof result.progress!=='object' || !('phase' in result)) return;
  return {result, p:result.progress as Partial<SnapshotProgress>};
}
const count=(n:unknown,max:number):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>=0 && n<=max;

export function verifiedProgress(value:unknown, libraryId:string) {
  const input=readProgress(value,libraryId);
  if (!input) return;
  const {result,p}=input;
  if (!count(p.totalParts,4096) || !count(p.parts,p.totalParts) || !count(p.totalImages,1_000_000)) return;
  const progress=OmniTransferProgress.safeParse(result.phase==='VALIDATING'
    ? {stage:'parts',completed:p.parts,total:p.totalParts}
    : result.phase==='DOWNLOADING' && p.parts===p.totalParts
      ? {stage:'images',completed:p.images,total:p.totalImages} : undefined);
  return progress.success ? progress.data : undefined;
}

export function snapshotMessage(value:unknown, libraryId:string, failed=false) {
  const input=readProgress(value,libraryId);
  if (!input) return;
  const {result,p}=input;
  if (failed) {
    const c=p.capacity;
    if (result.phase!=='WAITING_CAPACITY' || !('failureCode' in result) || result.failureCode!=='SNAPSHOT_CAPACITY' ||
        !c || !count(c.required,Number.MAX_SAFE_INTEGER) || !count(c.limit,Number.MAX_SAFE_INTEGER) ||
        c.limit===0 || c.required<=c.limit) return;
    return '本批至少需要 '+Math.ceil(c.required/1048576)+' MiB 暂存空间，当前上限 '+Math.floor(c.limit/1048576)+' MiB。请管理员核对数据库空间和上限后继续接收。';
  }
  const progress=verifiedProgress(value,libraryId);
  if (progress) return '已核对 '+progress.completed+' / '+progress.total+
    (progress.stage==='parts' ? ' 份清单。' : ' 张图片，整批核验通过后更新灵感库。');
  if (result.phase==='DOWNLOADING' && count(p.totalParts,4096) && p.parts===p.totalParts && p.images===0 && p.totalImages===0)
    return '已核对 0 / 0 张图片，整批核验通过后更新灵感库。';
}
export type SnapshotTaskInput={trigger?:string;userId?:string;workspaceId?:string;fromOmniCenter?:boolean;snapshotSessionId?:string;snapshotStartedAt?:string;snapshotChunks?:number;syncClaimId?:string;receiptBase?:ReceiptBase|null};
export class InspirationSyncClaimLost extends Error {constructor(){super('inspiration_sync_claim_lost');}}
export function continueSnapshotInput(input:SnapshotTaskInput,sessionId:string,now=new Date()):SnapshotTaskInput {
  if(!/^[A-Za-z0-9-]{1,128}$/.test(sessionId)||input.snapshotSessionId&&input.snapshotSessionId!==sessionId)throw new Error('snapshot_intent_conflict');
  const started=input.snapshotStartedAt?Date.parse(input.snapshotStartedAt):now.getTime(),chunks=(input.snapshotChunks??0)+1;
  if(!Number.isFinite(started)||started>now.getTime()+60_000||now.getTime()-started>=SNAPSHOT_INTENT_MS||!Number.isInteger(chunks)||chunks<1||chunks>20000)throw new Error('snapshot_intent_expired');
  return {...input,snapshotSessionId:sessionId,snapshotStartedAt:new Date(started).toISOString(),snapshotChunks:chunks};
}
