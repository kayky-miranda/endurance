-- Compras: documento de entrada, DF-e, aprovação de pedido e conferência (D65).
--
-- ADITIVA: colunas novas com DEFAULT/nulas, cinco tabelas novas, e duas
-- restrições afrouxadas que não invalidam dado existente:
--   ImportedInvoice.xml ganha DEFAULT '' (o resumo do DF-e chega sem XML);
--   Receipt.orderId passa a aceitar nulo (recebimento de nota SEM pedido).
-- O código antigo continua funcionando com o banco novo — pode ser aplicada
-- ANTES do deploy (DEPLOY §7).
--
-- Rollback (só com o código antigo no ar e SEM recebimentos sem pedido):
--   DROP TABLE "PurchaseOrderApproval", "PurchaseApprover", "PurchaseSettings",
--     "DfeSync", "ImportedInvoiceItem";
--   e as colunas novas de ImportedInvoice, FinancialEntry, PurchaseOrder, Receipt.

ALTER TABLE "FinancialEntry" ADD COLUMN     "bloqueado" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "importedInvoiceId" TEXT,
ADD COLUMN     "parcela" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "purchaseOrderId" TEXT,
ADD COLUMN     "supplierId" TEXT;

ALTER TABLE "ImportedInvoice" ADD COLUMN     "bloqueada" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "canceladaEm" TIMESTAMP(3),
ADD COLUMN     "completa" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "conferidoEm" TIMESTAMP(3),
ADD COLUMN     "conferidoPor" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "dfeVersao" BIGINT,
ADD COLUMN     "divergencias" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "duplicatas" JSONB,
ADD COLUMN     "etapa" TEXT NOT NULL DEFAULT 'faturado',
ADD COLUMN     "manifestacao" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "manifestadoEm" TIMESTAMP(3),
ADD COLUMN     "orderId" TEXT,
ADD COLUMN     "origem" TEXT NOT NULL DEFAULT 'xml',
ADD COLUMN     "recebidoEm" TIMESTAMP(3),
ADD COLUMN     "situacao" TEXT NOT NULL DEFAULT 'autorizada',
ADD COLUMN     "supplierId" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "vDesc" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "vFrete" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "vImpostos" DECIMAL(12,2) NOT NULL DEFAULT 0,
ALTER COLUMN "xml" SET DEFAULT '';

ALTER TABLE "PurchaseOrder" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "desconto" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "frete" DECIMAL(12,2) NOT NULL DEFAULT 0;

ALTER TABLE "Receipt" ADD COLUMN     "invoiceId" TEXT,
ALTER COLUMN "orderId" DROP NOT NULL;

CREATE TABLE "ImportedInvoiceItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "nItem" INTEGER NOT NULL,
    "cProd" TEXT NOT NULL DEFAULT '',
    "ean" TEXT NOT NULL DEFAULT '',
    "ncm" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'UN',
    "qty" DECIMAL(14,4) NOT NULL,
    "unitCost" DECIMAL(14,4) NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "productId" TEXT,
    "orderItemId" TEXT,
    "qtyReceived" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "avaria" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "note" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "ImportedInvoiceItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DfeSync" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "versaoNfe" BIGINT NOT NULL DEFAULT 0,
    "versaoCte" BIGINT NOT NULL DEFAULT 0,
    "ultimaConsulta" TIMESTAMP(3),
    "proximaConsulta" TIMESTAMP(3),
    "ultimoErro" TEXT NOT NULL DEFAULT '',
    "totalRecebidos" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DfeSync_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PurchaseSettings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "exigeAprovacao" BOOLEAN NOT NULL DEFAULT false,
    "autoAprovarAte" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "aprovacoesNecessarias" INTEGER NOT NULL DEFAULT 1,
    "toleranciaQtdBps" INTEGER NOT NULL DEFAULT 0,
    "toleranciaValorBps" INTEGER NOT NULL DEFAULT 0,
    "bloquearDivergenciaQtd" BOOLEAN NOT NULL DEFAULT true,
    "bloquearDivergenciaValor" BOOLEAN NOT NULL DEFAULT true,
    "cienciaAutomatica" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PurchaseSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PurchaseApprover" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "limite" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseApprover_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PurchaseOrderApproval" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "decisao" TEXT NOT NULL,
    "approverId" TEXT,
    "approverName" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseOrderApproval_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ImportedInvoiceItem_invoiceId_idx" ON "ImportedInvoiceItem"("invoiceId");

CREATE INDEX "ImportedInvoiceItem_organizationId_productId_idx" ON "ImportedInvoiceItem"("organizationId", "productId");

CREATE UNIQUE INDEX "DfeSync_organizationId_key" ON "DfeSync"("organizationId");

CREATE UNIQUE INDEX "PurchaseSettings_organizationId_key" ON "PurchaseSettings"("organizationId");

CREATE UNIQUE INDEX "PurchaseApprover_organizationId_userId_key" ON "PurchaseApprover"("organizationId", "userId");

CREATE INDEX "PurchaseOrderApproval_organizationId_orderId_idx" ON "PurchaseOrderApproval"("organizationId", "orderId");

CREATE INDEX "FinancialEntry_organizationId_supplierId_idx" ON "FinancialEntry"("organizationId", "supplierId");

CREATE INDEX "FinancialEntry_purchaseOrderId_idx" ON "FinancialEntry"("purchaseOrderId");

CREATE UNIQUE INDEX "FinancialEntry_organizationId_importedInvoiceId_parcela_key" ON "FinancialEntry"("organizationId", "importedInvoiceId", "parcela");

CREATE INDEX "ImportedInvoice_organizationId_etapa_idx" ON "ImportedInvoice"("organizationId", "etapa");

CREATE INDEX "ImportedInvoice_organizationId_emitCnpj_idx" ON "ImportedInvoice"("organizationId", "emitCnpj");

ALTER TABLE "ImportedInvoiceItem" ADD CONSTRAINT "ImportedInvoiceItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ImportedInvoiceItem" ADD CONSTRAINT "ImportedInvoiceItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "ImportedInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DfeSync" ADD CONSTRAINT "DfeSync_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PurchaseSettings" ADD CONSTRAINT "PurchaseSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PurchaseApprover" ADD CONSTRAINT "PurchaseApprover_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderApproval" ADD CONSTRAINT "PurchaseOrderApproval_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderApproval" ADD CONSTRAINT "PurchaseOrderApproval_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "ImportedInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Isolamento por empresa na mesma migração (padrão D59/D63).
DO $$
DECLARE t TEXT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'endurance_main' AND p.proname = 'current_org'
  ) THEN
    FOREACH t IN ARRAY ARRAY['ImportedInvoiceItem', 'DfeSync', 'PurchaseSettings',
                             'PurchaseApprover', 'PurchaseOrderApproval'] LOOP
      EXECUTE format('ALTER TABLE endurance_main.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE endurance_main.%I FORCE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS org_isolation ON endurance_main.%I', t);
      EXECUTE format(
        'CREATE POLICY org_isolation ON endurance_main.%I '
        || 'USING ("organizationId" = endurance_main.current_org()) '
        || 'WITH CHECK ("organizationId" = endurance_main.current_org())', t);
    END LOOP;
  END IF;
END $$;
