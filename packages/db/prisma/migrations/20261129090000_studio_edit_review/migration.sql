ALTER TABLE "StudioGeneratedMaterial"
  ADD COLUMN "editReview" JSONB,
  ADD COLUMN "editReviewRevision" INTEGER NOT NULL DEFAULT 0;
