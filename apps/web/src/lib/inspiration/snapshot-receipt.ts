import { Prisma, prisma } from '@brandai/db';
import { InspirationReceiveReceipt } from '@brandai/contracts';
import { receiveSource, receiverOrigin } from './config';
import { dailyReceiptsEnabled } from './daily-receipts';
import type { LibraryScope } from './library-scope';
import type { PublishedCase } from './protocol';
import { assertPublicationScope } from './publication-scope';
import { assertSnapshotReadScope, isSnapshotRelease } from './snapshot-catalog';

type Tx = Prisma.TransactionClient;
export type ReceiptBase = {
  libraryId: string;
  source: InspirationReceiveReceipt['source'];
  releaseId: string | null;
  visible: number;
  withdrawalSequence: number;
  daily: number | null;
  initialized: number | null;
};

// IDs are immutable per (library, case, revision). Keep v3 catalogs in SQL and
// never send record bodies, hashes, user IDs or the private baseline to clients.
async function visibleEntries(tx: Tx, library: LibraryScope, releaseId: string | null) {
  const libraryId = library.id;
  if (!releaseId) return Prisma.sql`SELECT NULL::text AS "caseId", NULL::text AS "recordId" WHERE false`;
  const release = await tx.inspirationRelease.findUniqueOrThrow({
    where: { libraryId_releaseId: { libraryId, releaseId } }, select: { manifest:true, snapshot:true },
  });
  if (isSnapshotRelease(release)) {
    assertSnapshotReadScope(release, library);
    return Prisma.sql`SELECT e."caseId", e."recordId"
      FROM "InspirationSnapshotReleasePart" p
      JOIN "InspirationSnapshotCatalogEntry" e USING ("libraryId","partHash")
      JOIN "InspirationLibraryRecord" r ON r.id=e."recordId" AND r."libraryId"=e."libraryId"
      JOIN "InspirationLibraryState" s ON s."libraryId"=p."libraryId"
      WHERE p."libraryId"=${libraryId} AND p."releaseId"=${releaseId}
        AND NOT r.deleted AND r.body->>'display_permission'='allowed'
        AND NOT (s.withdrawn ? e."caseId")`;
  }
  // Legacy snapshots may contain records outside today's display grants.
  const ids = Object.values(release.snapshot as Record<string,string>);
  const entries: Record<string,string> = Object.create(null);
  for (let i = 0; i < ids.length; i += 1000) {
    const records = await tx.inspirationRecord.findMany({
      where: { libraryId, deleted:false, id:{in:ids.slice(i,i+1000)} },
      select: { id:true, caseId:true, body:true },
    });
    for (const row of records) {
      const body = row.body as unknown as PublishedCase;
      if (body.display_permission !== 'allowed') continue;
      try { assertPublicationScope(body, library, receiverOrigin()); } catch { continue; }
      entries[row.caseId] = row.id;
    }
  }
  return Prisma.sql`SELECT e.key AS "caseId", e.value AS "recordId"
    FROM jsonb_each_text(${JSON.stringify(entries)}::jsonb) e
    JOIN "InspirationLibraryState" s ON s."libraryId"=${libraryId}
    WHERE NOT (s.withdrawn ? e.key)`;
}

async function imageCounts(tx:Tx, library:LibraryScope) {
  const { ownerId, id:libraryId } = library;
  if (!dailyReceiptsEnabled(ownerId)) return {daily:null, initialized:null};
  const daily = await tx.inspirationImageReceipt.count({where:{ownerId,libraryId,receivedDay:{not:null}}});
  const initialized = await tx.inspirationImageReceipt.count({where:{ownerId,libraryId,initializationId:{not:null}}});
  return {daily, initialized};
}

async function current(tx:Tx, library:LibraryScope) {
  const source = receiveSource(library.kind, library.id);
  if (source==='unconfigured') throw new Error('Unconfigured source');
  const state = await tx.inspirationState.findUnique({
    where:{libraryId:library.id}, select:{activeRelease:true,withdrawalSequence:true},
  });
  const releaseId = state?.activeRelease ?? null;
  const entries = await visibleEntries(tx,library,releaseId);
  const images = await imageCounts(tx,library);
  const point:Omit<ReceiptBase,'visible'>={libraryId:library.id,source,releaseId,withdrawalSequence:state?.withdrawalSequence??0,...images};
  return {entries,point};
}

// Capture once before checking withdrawals. A pending chunk persists just this
// small baseline and can finish after a worker restart without recounting it.
export async function startReceipt(library:LibraryScope):Promise<ReceiptBase> {
  return prisma.$transaction(async tx => {
    const {entries,point} = await current(tx,library);
    const [row] = await tx.$queryRaw<Array<{visible:number}>>(Prisma.sql`
      SELECT count(*)::int AS visible FROM (${entries}) AS visible_cases`);
    if (!row) throw new Error('Missing receipt baseline');
    return {...point,visible:row.visible};
  },{isolationLevel:'RepeatableRead',timeout:10000});
}

type Totals = {added:number;updated:number;unchanged:number};
export function receiptDelta(base:ReceiptBase,end:Omit<ReceiptBase,'visible'>,totals:Totals) {
  if (base.libraryId!==end.libraryId || base.source!==end.source || end.withdrawalSequence<base.withdrawalSequence) return null;
  const increment = (before:number|null,after:number|null) => before===null || after===null ? null : after-before;
  const value = InspirationReceiveReceipt.safeParse({
    source:base.source, fromReleaseId:base.releaseId, toReleaseId:end.releaseId,
    ...totals, removed:base.visible-totals.updated-totals.unchanged,
    newImages:increment(base.daily,end.daily),initializedImages:increment(base.initialized,end.initialized),
  });
  return value.success ? value.data : null;
}

export async function finishReceipt(library:LibraryScope,base:ReceiptBase) {
  if (base.libraryId!==library.id) return null;
  return prisma.$transaction(async tx => {
    const {entries,point} = await current(tx,library);
    // Cumulative withdrawals can only grow. The surviving intersection is
    // identical under the current list. Subtract from the original visible
    // count to include newly withdrawn cases, even on an unchanged release.
    const previous = base.releaseId===point.releaseId ? Prisma.sql`SELECT * FROM present`
      : await visibleEntries(tx,library,base.releaseId);
    const [row] = await tx.$queryRaw<Totals[]>(Prisma.sql`
      WITH present AS (${entries}), prior AS (${previous})
      SELECT count(*) FILTER (WHERE b."caseId" IS NULL)::int AS added,
             count(*) FILTER (WHERE b."recordId"<>a."recordId")::int AS updated,
             count(*) FILTER (WHERE b."recordId"=a."recordId")::int AS unchanged
      FROM present a LEFT JOIN prior b USING ("caseId")`);
    return row ? receiptDelta(base,point,row) : null;
  },{isolationLevel:'RepeatableRead',timeout:10000});
}
