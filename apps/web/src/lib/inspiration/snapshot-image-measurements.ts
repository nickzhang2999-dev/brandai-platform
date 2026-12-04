import { SolImageMeasurements } from "@brandai/contracts";
import { Prisma, prisma } from "@brandai/db";
import { z } from "zod";
import { receiverOrigin } from "./config";
import { snapshotAnalysisAllowedSql } from "./snapshot-catalog";

const storedMeasurements = z.object({ version: z.literal(1), data: SolImageMeasurements.nullable() });
type ImageTarget = { caseId: string; revision: number; imageId?: string };
type ClaimedImage = { sha256: string; until: Date };

function activeImages(libraryId: string, origin: string) {
  return Prisma.sql`
    SELECT e."caseId", r.revision, picture->>'image_id' AS "imageId", f.sha256
    FROM "InspirationLibraryState" s
    JOIN "InspirationLibrary" l ON l.id=s."libraryId" AND l.kind='SHARED'
    JOIN "InspirationLibraryIdentity" library_identity ON library_identity.id=l.id AND library_identity."ownerId"=l."ownerId"
    JOIN "InspirationLibraryRelease" active ON active."libraryId"=s."libraryId" AND active."releaseId"=s."activeRelease"
    JOIN "InspirationSnapshotReleasePart" p ON p."libraryId"=s."libraryId" AND p."releaseId"=s."activeRelease"
    JOIN "InspirationSnapshotCatalogEntry" e ON e."libraryId"=p."libraryId" AND e."partHash"=p."partHash"
    JOIN "InspirationLibraryRecord" r ON r.id=e."recordId" AND r."libraryId"=e."libraryId"
    CROSS JOIN LATERAL jsonb_array_elements(r.body->'images') picture
    JOIN "InspirationSnapshotPartObject" f ON f."libraryId"=e."libraryId" AND f."partHash"=e."partHash" AND f.path=picture->>'path'
    WHERE s."libraryId"=${libraryId} AND NOT r.deleted
      AND active.manifest->>'schema_version'='3'
      AND active.manifest #>> '{recipient,kind}'='library'
      AND active.manifest #>> '{recipient,library_id}'=${libraryId}
      AND active.manifest #>> '{recipient,origin}'=${origin}
      AND r.body->>'display_permission'='allowed'
      AND NOT (s.withdrawn ? e."caseId")
      AND (${snapshotAnalysisAllowedSql()})
  `;
}

/** Read retained measurements by authorized case revision, optionally narrowed to a single image. */
export async function readSnapshotImageMeasurements(libraryId: string, targets: ImageTarget[]) {
  const measurements = new Map<string, Map<string, SolImageMeasurements>>();
  const origin = receiverOrigin();
  if (!origin || !targets.length) return measurements;
  const rows = await prisma.$queryRaw<Array<{ caseId: string; imageId: string; payload: unknown }>>(Prisma.sql`
    WITH current_images AS (${activeImages(libraryId, origin)})
    SELECT i."caseId", i."imageId", asset."pixelMeasurements" AS payload
    FROM current_images i
    JOIN jsonb_to_recordset(${JSON.stringify(targets)}::jsonb) AS target("caseId" text, revision int, "imageId" text)
      ON target."caseId"=i."caseId" AND target.revision=i.revision
        AND (target."imageId" IS NULL OR target."imageId"=i."imageId")
    JOIN "InspirationSnapshotObject" asset ON asset."libraryId"=${libraryId} AND asset.sha256=i.sha256
    WHERE asset."pixelMeasurements" IS NOT NULL
  `);
  for (const row of rows) {
    const stored = storedMeasurements.safeParse(row.payload);
    if (!stored.success || !stored.data.data) continue;
    const images = measurements.get(row.caseId) ?? new Map<string, SolImageMeasurements>();
    images.set(row.imageId, stored.data.data);
    measurements.set(row.caseId, images);
  }
  return measurements;
}

/** A short library-owned lease allows multiple worker replicas without redundant decoding. */
export async function claimSnapshotImageMeasurement(libraryId: string, origin: string) {
  return prisma.$transaction(async tx => {
    const [lock] = await tx.$queryRaw<Array<{ held: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${"inspiration-pixels:" + libraryId})) AS held
    `;
    if (!lock?.held) return null;
    const [lease] = await tx.$queryRaw<ClaimedImage[]>(Prisma.sql`
      WITH current_images AS (${activeImages(libraryId, origin)}),
      next_image AS (
        SELECT asset.sha256
        FROM "InspirationSnapshotObject" asset
        WHERE asset."libraryId"=${libraryId} AND asset."pixelMeasurements" IS NULL
          AND EXISTS (SELECT 1 FROM current_images i WHERE i.sha256=asset.sha256)
          AND NOT EXISTS (
            SELECT 1 FROM "InspirationSnapshotObject" busy
            WHERE busy."libraryId"=${libraryId} AND busy."pixelMeasurementLeaseUntil">clock_timestamp()
          )
        ORDER BY asset.sha256
        LIMIT 1
      )
      UPDATE "InspirationSnapshotObject" asset
      SET "pixelMeasurementLeaseUntil"=clock_timestamp() + interval '15 seconds'
      FROM next_image
      WHERE asset."libraryId"=${libraryId} AND asset.sha256=next_image.sha256
      RETURNING asset.sha256, asset."pixelMeasurementLeaseUntil" AS until
    `);
    return lease ?? null;
  });
}

export async function readClaimedSnapshotImage(libraryId: string, origin: string, lease: ClaimedImage) {
  const [asset] = await prisma.$queryRaw<Array<{ bytes: Uint8Array; size: number }>>(Prisma.sql`
    WITH current_images AS (${activeImages(libraryId, origin)})
    SELECT asset.bytes, asset.size
    FROM "InspirationSnapshotObject" asset
    WHERE asset."libraryId"=${libraryId} AND asset.sha256=${lease.sha256}
      AND asset."pixelMeasurementLeaseUntil"=${lease.until}::timestamptz
      AND asset."pixelMeasurementLeaseUntil">clock_timestamp()
      AND EXISTS (SELECT 1 FROM current_images i WHERE i.sha256=asset.sha256)
  `);
  return asset;
}

/** Undefined abandons an in-flight claim. Null records a verified object that could not be measured. */
export async function finishSnapshotImageMeasurement(libraryId: string, origin: string, lease: ClaimedImage, data: SolImageMeasurements | null | undefined) {
  const payload = data === undefined ? null : JSON.stringify({ version: 1, data });
  await prisma.$executeRaw(Prisma.sql`
    WITH current_images AS (${activeImages(libraryId, origin)})
    UPDATE "InspirationSnapshotObject" asset
    SET "pixelMeasurements"=CASE WHEN asset."pixelMeasurementLeaseUntil">clock_timestamp()
      AND EXISTS (SELECT 1 FROM current_images i WHERE i.sha256=asset.sha256)
      THEN COALESCE(${payload}::jsonb, asset."pixelMeasurements") ELSE asset."pixelMeasurements" END,
      "pixelMeasurementLeaseUntil"=NULL
    WHERE asset."libraryId"=${libraryId} AND asset.sha256=${lease.sha256}
      AND asset."pixelMeasurementLeaseUntil"=${lease.until}::timestamptz
  `);
}
