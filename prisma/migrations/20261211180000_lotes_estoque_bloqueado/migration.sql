-- Lotes/validade e estoque bloqueado (D67). ADITIVA: colunas com DEFAULT e
-- uma tabela nova (ProductLot) com política de isolamento. O código antigo
-- ignora tudo — pode ser aplicada antes do deploy.
-- Rollback: DROP TABLE "ProductLot"; DROP COLUMN "lote","validade",
--   "qtyBloqueada" (ImportedInvoiceItem), "bloqueado" (Location),
--   "entradaAntecipada" (PurchaseSettings).

ALTER TABLE "ImportedInvoiceItem" ADD COLUMN     "lote" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "qtyBloqueada" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "validade" TIMESTAMP(3);

ALTER TABLE "Location" ADD COLUMN     "bloqueado" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "PurchaseSettings" ADD COLUMN     "entradaAntecipada" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ProductLot" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "lote" TEXT NOT NULL,
    "validade" TIMESTAMP(3),
    "qty" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductLot_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProductLot_organizationId_validade_idx" ON "ProductLot"("organizationId", "validade");

CREATE UNIQUE INDEX "ProductLot_productId_locationId_lote_key" ON "ProductLot"("productId", "locationId", "lote");

ALTER TABLE "ProductLot" ADD CONSTRAINT "ProductLot_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProductLot" ADD CONSTRAINT "ProductLot_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProductLot" ADD CONSTRAINT "ProductLot_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;


DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'endurance_main' AND p.proname = 'current_org'
  ) THEN
    EXECUTE 'ALTER TABLE endurance_main."ProductLot" ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE endurance_main."ProductLot" FORCE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS org_isolation ON endurance_main."ProductLot"';
    EXECUTE 'CREATE POLICY org_isolation ON endurance_main."ProductLot" '
         || 'USING ("organizationId" = endurance_main.current_org()) '
         || 'WITH CHECK ("organizationId" = endurance_main.current_org())';
  END IF;
END $$;
