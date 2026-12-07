-- CreateIndex
CREATE INDEX "FiscalDocument_organizationId_status_dataCancel_idx" ON "FiscalDocument"("organizationId", "status", "dataCancel");

-- CreateIndex
CREATE INDEX "Sale_organizationId_createdAt_idx" ON "Sale"("organizationId", "createdAt");

