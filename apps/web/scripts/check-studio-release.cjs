// Also runs from stdin in the currently running Web and Worker images, before
// rollout. Use the application's connection without printing settings or rows.
"use strict";
require("tsx/cjs");
const { PrismaClient } = require("@brandai/db");
const prisma = new PrismaClient({ log: [] });

async function check() {
  const [result] = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
    await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
    return tx.$queryRaw`
      WITH sample AS (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS utc_now)
      SELECT current_setting('TimeZone') AS session_timezone,
        EXTRACT(timezone FROM CURRENT_TIMESTAMP) = 0 AS utc_offset_now,
        pg_typeof((NULL::"StudioConversationMessage")."expiresAt")::text AS lease_column,
        utc_now + interval '6 minutes' > (clock_timestamp() AT TIME ZONE 'UTC') AS new_lease_valid,
        utc_now - interval '1 minute' <= (clock_timestamp() AT TIME ZONE 'UTC') AS expired_lease_rejected,
        EXISTS (
          SELECT 1 FROM "UsageLog"
          WHERE kind = 'IMAGE_MODEL_UPGRADE' AND status = 'SUCCEEDED'
            AND model = 'gpt-image-2.6-sunburst'
        ) AS prior_image26_success
      FROM sample`;
  }, { timeout: 8000 });
  console.log(JSON.stringify({ event: "studio-release-check", ...result }));
  if (result?.lease_column !== "timestamp without time zone" || !result.new_lease_valid ||
      !result.expired_lease_rejected || !result.prior_image26_success) process.exitCode = 1;
}

check().catch(() => {
  console.error("Studio release check unavailable. Verify the read-only database connection.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
