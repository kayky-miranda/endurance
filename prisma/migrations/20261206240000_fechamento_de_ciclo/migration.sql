-- Fechamento de ciclo: fatura detalhada em linhas e saldo de crédito.
--
-- Aditivo. As colunas novas da Invoice têm DEFAULT, então as faturas que já
-- existem passam a ter totalCents = 0 e cycleKey NULL — e é o correto: elas não
-- vieram de fechamento de ciclo e não têm linhas. O `amount` (Decimal) delas
-- continua sendo a verdade, e o código sabe disso.

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "creditoAplicadoCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "creditoGeradoCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "cycleKey" TEXT,
ADD COLUMN     "planVersionId" TEXT,
ADD COLUMN     "totalCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "vendasElegiveisCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "creditoCents" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "InvoiceLine" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "descricao" TEXT NOT NULL,
    "quantidade" INTEGER NOT NULL DEFAULT 1,
    "unitarioCents" INTEGER NOT NULL DEFAULT 0,
    "totalCents" INTEGER NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "InvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InvoiceLine_invoiceId_ordem_idx" ON "InvoiceLine"("invoiceId", "ordem");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_organizationId_cycleKey_key" ON "Invoice"("organizationId", "cycleKey");

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

