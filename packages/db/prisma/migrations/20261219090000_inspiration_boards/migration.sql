CREATE TABLE "InspirationBoard" (
    "id" TEXT PRIMARY KEY,
    "workspaceId" TEXT NOT NULL REFERENCES "BrandWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "projectId" TEXT REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "items" JSONB NOT NULL CHECK (jsonb_typeof("items") = 'array' AND jsonb_array_length("items") <= 4),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "InspirationBoard_workspaceId_userId_updatedAt_idx" ON "InspirationBoard"("workspaceId","userId","updatedAt");
CREATE INDEX "InspirationBoard_projectId_idx" ON "InspirationBoard"("projectId");

ALTER TABLE "InspirationLibraryChat" ADD COLUMN "evidenceScope" JSONB;
