-- Centro de custo do pedido ao título, aprovação obrigatória por centro ou
-- categoria, e responsável pelo pedido (D70). ADITIVA: colunas opcionais ou com
-- DEFAULT; o código antigo ignora. Nenhuma tabela nova (RLS não muda).
-- Rollback: DROP COLUMN das colunas abaixo.
ALTER TABLE "PurchaseOrder" ADD COLUMN "costCenterId" TEXT,
ADD COLUMN "createdByName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ImportedInvoice" ADD COLUMN "costCenterId" TEXT;
ALTER TABLE "FinancialEntry" ADD COLUMN "costCenterId" TEXT;
ALTER TABLE "PurchaseSettings" ADD COLUMN "centrosObrigatorios" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "categoriasObrigatorias" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
