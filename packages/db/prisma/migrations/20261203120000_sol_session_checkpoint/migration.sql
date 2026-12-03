CREATE TABLE "SolSessionCheckpoint" (
  "sessionId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "bindingId" TEXT NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "SolSessionCheckpoint_pkey" PRIMARY KEY ("sessionId"),
  CONSTRAINT "SolSessionCheckpoint_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AsyncTask"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SolSessionCheckpoint_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "BrandWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SolSessionCheckpoint_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SolSessionCheckpoint_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "SolSessionCheckpoint_taskId_key" ON "SolSessionCheckpoint"("taskId");
CREATE INDEX "SolSessionCheckpoint_workspaceId_idx" ON "SolSessionCheckpoint"("workspaceId");
CREATE INDEX "SolSessionCheckpoint_projectId_idx" ON "SolSessionCheckpoint"("projectId");
CREATE INDEX "SolSessionCheckpoint_userId_idx" ON "SolSessionCheckpoint"("userId");
