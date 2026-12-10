CREATE TABLE "SolCaseResearch" (
  "id" TEXT PRIMARY KEY,
  "workspaceId" TEXT NOT NULL REFERENCES "BrandWorkspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "projectId" TEXT NOT NULL REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "authorId" TEXT NOT NULL REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "query" TEXT NOT NULL,
  "mode" TEXT NOT NULL CHECK ("mode" IN ('fast','deep')),
  "state" TEXT NOT NULL DEFAULT 'queued' CHECK ("state" IN ('queued','researching','reranking','complete','failed','cancelled')),
  "fast" JSONB,
  "deep" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "SolCaseResearch_workspaceId_projectId_authorId_createdAt_idx"
  ON "SolCaseResearch" ("workspaceId","projectId","authorId","createdAt");
CREATE INDEX "SolCaseResearch_state_updatedAt_idx" ON "SolCaseResearch" ("state","updatedAt");

ALTER TABLE "SolDesignMemory" ADD COLUMN "layoutSide" TEXT
  CHECK ("layoutSide" IS NULL OR "layoutSide" IN ('left','right') AND "productAssetId" IS NOT NULL AND "category" = '构图');
