-- Each explicit correction gets its own confirmation. Existing confirmations are revision 1.
ALTER TABLE "SolDesignMemory"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  ADD COLUMN "previousId" TEXT REFERENCES "SolDesignMemory"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
CREATE UNIQUE INDEX "SolDesignMemory_previousId_key" ON "SolDesignMemory"("previousId");
