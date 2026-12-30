-- psql -X -v ON_ERROR_STOP=1 -v workspace_id=... -v request_id=... -f scripts/diagnose-studio-generation.sql
-- Supply one authorized Studio request. Only counts, statuses and elapsed ms
-- leave the database. Null means the evidence is missing or ambiguous.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
WITH timings AS (
  SELECT g.status, a.status AS archive_status, a.attempts AS archive_attempts,
         u.rows_seen, u.ai_ms,
         m."startedAt" - m."createdAt" AS conversation_wait,
         g."createdAt" - m."startedAt" AS conversation_work,
         g."startedAt" - g."createdAt" AS before_claim,
         g."finishedAt" - g."startedAt" AS worker_span,
         g."finishedAt" - g."createdAt" AS record_span,
         a."createdAt" - g."finishedAt" AS before_archive,
         a."startedAt" - a."createdAt" AS archive_wait,
         CASE WHEN a.status = 'SUCCEEDED' THEN a."updatedAt" - a."startedAt" END AS archive_work
  FROM "StudioGenerationRequest" r
  JOIN "Generation" g ON g.id = r."generationId"
    AND g."workspaceId" = r."workspaceId" AND g."projectId" = r."projectId"
  LEFT JOIN "StudioConversation" c ON c."workspaceId" = r."workspaceId"
    AND c."projectId" = r."projectId" AND c."userId" = r."userId"
  LEFT JOIN "StudioConversationMessage" m ON m."conversationId" = c.id AND m."generationRequestId" = r.id
  LEFT JOIN "StudioGeneratedMaterial" a ON a."requestId" = r.id AND a."workspaceId" = r."workspaceId"
    AND a."projectId" = r."projectId" AND a."userId" = r."userId"
  CROSS JOIN LATERAL (
    SELECT COUNT(*) AS rows_seen,
           CASE WHEN COUNT(*) = 1 AND bool_and(l.status = 'SUCCEEDED') THEN MAX(l."latencyMs") END AS ai_ms
    FROM "UsageLog" l
    WHERE l."workspaceId" = r."workspaceId" AND l."generationId" = g.id AND l.kind = 'GENERATE'
  ) u
  WHERE r."workspaceId" = :'workspace_id' AND r.id = :'request_id'
)
SELECT status,
       extract(epoch FROM conversation_wait) * 1000 AS conversation_wait_ms,
       extract(epoch FROM conversation_work) * 1000 AS conversation_work_ms,
       extract(epoch FROM record_span) * 1000 AS generation_record_ms,
       extract(epoch FROM before_claim) * 1000 AS before_claim_ms,
       extract(epoch FROM worker_span) * 1000 AS worker_ms,
       rows_seen AS usage_rows, ai_ms,
       extract(epoch FROM worker_span) * 1000 - ai_ms AS worker_other_ms,
       archive_status, archive_attempts,
       extract(epoch FROM before_archive) * 1000 AS before_archive_ms,
       extract(epoch FROM archive_wait) * 1000 AS archive_wait_ms,
       extract(epoch FROM archive_work) * 1000 AS archive_work_ms
FROM timings;
COMMIT;
