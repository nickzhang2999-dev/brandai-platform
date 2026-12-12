-- Only short-lived encrypted capabilities, never source images or credentials in the task view.
CREATE TABLE "SolVisualCheckpoint" (
  "requestId" TEXT NOT NULL PRIMARY KEY,
  "taskId" TEXT NOT NULL REFERENCES "AsyncTask"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ticket" TEXT NOT NULL,
  "nextCheckAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "SolVisualCheckpoint_nextCheckAt_idx" ON "SolVisualCheckpoint"("nextCheckAt");
CREATE INDEX "SolVisualCheckpoint_taskId_idx" ON "SolVisualCheckpoint"("taskId");
