ALTER TABLE "InspirationSnapshotObject"
  ADD COLUMN "pixelMeasurements" JSONB,
  ADD COLUMN "pixelMeasurementLeaseUntil" TIMESTAMPTZ(3);
