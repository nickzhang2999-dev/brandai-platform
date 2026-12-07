ALTER TABLE "SolDesignMemory"
  ADD COLUMN "productAssetId" TEXT,
  ADD COLUMN "productAssetSha256" TEXT,
  ADD CONSTRAINT "SolDesignMemory_product_scope_check" CHECK (
    ("productAssetId" IS NULL AND "productAssetSha256" IS NULL)
    OR ("projectId" IS NOT NULL AND "productAssetId" IS NOT NULL
      AND "productAssetSha256" IS NOT NULL AND "productAssetSha256" ~ '^[a-f0-9]{64}$')
  );
CREATE INDEX "SolDesignMemory_workspaceId_projectId_productAssetId_idx"
  ON "SolDesignMemory"("workspaceId", "projectId", "productAssetId");
