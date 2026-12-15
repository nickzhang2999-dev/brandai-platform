-- Existing and previously accepted home requests keep their identity.
ALTER TABLE "WorkbenchProjectState" ADD COLUMN "homeReleasedAt" TIMESTAMP(3);
