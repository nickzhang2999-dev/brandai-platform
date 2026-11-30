CREATE TABLE "SolPilotUsage" (
  "bindingId" TEXT NOT NULL,
  operation TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY ("bindingId", operation)
);

ALTER TABLE "DeepFlareWorkOrderDispatch" ADD COLUMN "pilotBindingId" TEXT;

-- Never let a previously queued Sol image reach ordinary Studio credentials after upgrade.
-- Already submitted work keeps its original recovery receipt. Studio-only jobs stay untouched.
UPDATE "StudioGenerationRequest" r SET "jobData" = r."jobData" || '{"solPilotBindingId":null}'::jsonb
WHERE r.status = 'PENDING' AND r."providerStartedAt" IS NULL AND (
  EXISTS (SELECT 1 FROM "DeepFlareWorkOrderDispatch" d WHERE d."nativeRequestId" = r.id)
  OR EXISTS (SELECT 1 FROM "AsyncTask" t WHERE t.kind = 'SOL_POSTER_BRIEF_V1'
    AND t."workspaceId" = r."workspaceId" AND t."refId" = r."projectId" AND (
      t."resultJson"->>'imageRequestId' = r.id OR t."resultJson"->>'editRequestId' = r.id
      OR (t."resultJson"->'deliveries') ? r.id
      OR t."resultJson"->'imageSet'->>'appearance' = r.id OR t."resultJson"->'imageSet'->>'scene' = r.id
      OR t."resultJson"->'imageSet'->>'detail' = r.id)));
