import {Prisma,prisma} from '@brandai/db';
import {receiverOrigin} from './config';
import type {LibraryScope} from './library-scope';
import {LibraryRecipient} from './publication-scope';
import {CATALOG_MAX_PAGE_SIZE,CATALOG_PAGE_SIZE,EXACT_TITLE_SCORE,catalogQuery,type CatalogFilters,type CatalogPage} from './catalog';

export function isSnapshotRelease(release:{manifest:unknown;snapshot?:unknown}|null|undefined) {
  return !!release && typeof release.manifest==='object' && release.manifest!==null
    && (release.manifest as {schema_version?:number}).schema_version===3;
}
export function assertSnapshotReadScope(release:{manifest:unknown},library:LibraryScope) {
  const recipient=LibraryRecipient.parse((release.manifest as {recipient?:unknown}).recipient);
  if(library.kind!=='SHARED'||recipient.library_id!==library.id||recipient.origin!==receiverOrigin())throw new Error('Publication recipient mismatch');
}
/** Apply the same bounded query before SQL counting, sorting and paging.
 * English boundary patterns contain normalized alphanumerics only. Never
 * insert raw input in SQL or interpret a user-supplied regular expression. */
export function snapshotScoreSql(query: string): Prisma.Sql {
  const {exact, terms} = catalogQuery(query);
  if (!exact) return Prisma.sql`0`;
  const title = Prisma.sql`lower(r.body->>'title')`;
  const checks = terms.map(({term, pattern, anchor, weight}) => ({
    term, anchor, weight,
    hit: pattern ? Prisma.sql`e."searchText" ~ ${pattern.source}` : Prisma.sql`strpos(e."searchText",${term}) > 0`,
  }));
  const anchors = checks.filter(check => check.anchor).map(check => check.hit);
  const scores = checks.map(({hit, term, weight}) => Prisma.sql`
    CASE WHEN ${hit} THEN ${weight} + CASE WHEN strpos(${title},${term}) > 0 THEN 4 ELSE 0 END ELSE 0 END`);
  return Prisma.sql`CASE
    WHEN ${title} = ${exact} THEN ${EXACT_TITLE_SCORE}
    ${anchors.length ? Prisma.sql`WHEN (${Prisma.join(anchors,' OR ')}) THEN (${Prisma.join(scores,' + ')})` : Prisma.empty}
    ELSE 0 END`;
}

// Reuse the exact case, source and image permission predicate for snapshot readers.
export function snapshotAnalysisAllowedSql() {
  return Prisma.sql`r.body->'permissions'->>'analysis'='allowed'
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements((r.body->'sources')||(r.body->'images')) entity
      WHERE entity->'permissions'->>'analysis' IS DISTINCT FROM 'allowed')`;
}

function visibleCatalog(libraryId:string, releaseId:string) {
  return Prisma.sql`FROM "InspirationSnapshotReleasePart" p
    JOIN "InspirationSnapshotCatalogEntry" e USING("libraryId","partHash")
    JOIN "InspirationLibraryRecord" r ON r.id=e."recordId" AND r."libraryId"=e."libraryId"
    JOIN "InspirationLibraryState" s ON s."libraryId"=p."libraryId"
    WHERE p."libraryId"=${libraryId} AND p."releaseId"=${releaseId}
      AND r.deleted=false AND r.body->>'display_permission'='allowed'
      AND s."activeRelease"=p."releaseId" AND NOT (s.withdrawn ? e."caseId")`;
}

/** Only count the active visible index. Do not hydrate every record or infer
 * the available filters from the first page. Count each case once per tag. */
export function snapshotFacetRows(libraryId:string, releaseId:string) {
  return prisma.$queryRaw<Array<{groupName:string; tag:string; total:number}>>(Prisma.sql`
    WITH visible AS (
      SELECT e."caseId", e."contentType", e.industry, e.medium, e.task
      ${visibleCatalog(libraryId,releaseId)}
    )
    SELECT f."groupName", t.tag, COUNT(DISTINCT v."caseId")::int AS total
    FROM visible v CROSS JOIN LATERAL (VALUES
      ('kind', ARRAY[v."contentType"]::text[]), ('industry', v.industry),
      ('medium', v.medium), ('task', v.task)
    ) AS f("groupName", tags)
    CROSS JOIN LATERAL unnest(f.tags) AS t(tag)
    GROUP BY f."groupName", t.tag`);
}

/** Only the selected page's record bodies enter JS; all history stays in SQL. */
export async function snapshotCatalogPage(libraryId:string,releaseId:string,filters:CatalogFilters={},page:CatalogPage={},options:{analysisOnly?:boolean;exactTitle?:string;brand?:string}={}) {
  const rawSize=page.limit??CATALOG_PAGE_SIZE;
  const size=Number.isFinite(rawSize)?Math.min(Math.max(Math.trunc(rawSize),1),CATALOG_MAX_PAGE_SIZE):CATALOG_PAGE_SIZE;
  const query=filters.q?.trim()??'',cursor=page.cursor?.trim()||null;
  if(query.length>500||cursor&&cursor.length>128)throw new Error('Invalid snapshot catalog query');
  const score=snapshotScoreSql(query);
  const base=Prisma.sql`${visibleCatalog(libraryId, releaseId)}
      ${options.analysisOnly?Prisma.sql`AND (${snapshotAnalysisAllowedSql()})`:Prisma.empty}`;
  const filtersSql=Prisma.sql`${options.exactTitle?Prisma.sql`AND lower(r.body->>'title')=lower(${options.exactTitle})`:Prisma.empty}
    ${options.brand?Prisma.sql`AND lower(r.body->>'brand_or_team')=lower(${options.brand})`:Prisma.empty}
    ${filters.kind?Prisma.sql`AND e."contentType"=${filters.kind}`:Prisma.empty}
    ${filters.industry?Prisma.sql`AND ${filters.industry}=ANY(e.industry)`:Prisma.empty}
    ${filters.medium?Prisma.sql`AND ${filters.medium}=ANY(e.medium)`:Prisma.empty}
    ${filters.task?Prisma.sql`AND ${filters.task}=ANY(e.task)`:Prisma.empty}`;
  const candidates=Prisma.sql`SELECT e."caseId",r.id,${score} AS score ${base} ${filtersSql}`;
  const matched=Prisma.sql`SELECT * FROM candidates ${query?Prisma.sql`WHERE score>0`:Prisma.empty}`;
  // A repeatable-read page pins counts, cursor and current withdrawals together.
  return prisma.$transaction(async tx=>{
    const [totals]=await tx.$queryRaw<Array<{count:bigint}>>(Prisma.sql`SELECT count(*) AS count ${base}`);
    const [counts]=await tx.$queryRaw<Array<{count:bigint}>>(Prisma.sql`WITH candidates AS (${candidates}), matched AS (${matched}) SELECT count(*) AS count FROM matched`);
    const rows=await tx.$queryRaw<Array<{id:string;caseId:string}>>(Prisma.sql`WITH candidates AS (${candidates}), matched AS (${matched})
      SELECT id,"caseId" FROM matched
      ${cursor?Prisma.sql`WHERE EXISTS(SELECT 1 FROM matched WHERE "caseId"=${cursor}) AND
        (score<(SELECT score FROM matched WHERE "caseId"=${cursor}) OR
         (score=(SELECT score FROM matched WHERE "caseId"=${cursor}) AND "caseId" COLLATE "C">${cursor} COLLATE "C"))`:Prisma.empty}
      ORDER BY score DESC,"caseId" COLLATE "C" ASC LIMIT ${size+1}`);
    const selected=rows.slice(0,size),hasMore=rows.length>size;
    const records=selected.length?await tx.inspirationRecord.findMany({where:{libraryId,id:{in:selected.map(row=>row.id)},deleted:false}}):[];
    const byId=new Map(records.map(row=>[row.id,row]));
    return {records:selected.flatMap(row=>byId.has(row.id)?[byId.get(row.id)!]:[]),caseCount:Number(totals?.count??0),matchedCount:Number(counts?.count??0),hasMore,nextCursor:hasMore?selected.at(-1)!.caseId:null};
  },{isolationLevel:'RepeatableRead',timeout:10000});
}
