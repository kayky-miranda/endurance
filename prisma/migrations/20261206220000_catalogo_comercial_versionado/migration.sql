-- Catálogo comercial configurável e versionado.
--
-- Puramente aditivo: duas tabelas novas e duas colunas NULÁVEIS na Subscription.
-- Nenhuma linha existente muda de valor, e nenhum contrato muda de preço — uma
-- assinatura com planVersionId nulo continua lendo o catálogo em TypeScript,
-- exatamente como antes desta migração.

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "planRefId" TEXT,
ADD COLUMN     "planVersionId" TEXT;

-- CreateTable
CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "rank" INTEGER NOT NULL DEFAULT 0,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "contactSales" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanVersion" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "estrategia" TEXT NOT NULL DEFAULT 'FIXED',
    "mensalidadeCents" INTEGER NOT NULL DEFAULT 0,
    "percentualBps" INTEGER NOT NULL DEFAULT 0,
    "tetoCents" INTEGER NOT NULL DEFAULT 0,
    "seats" INTEGER NOT NULL DEFAULT 2,
    "extraSeatCents" INTEGER,
    "aiCredits" INTEGER NOT NULL DEFAULT 0,
    "fiscalDocs" INTEGER NOT NULL DEFAULT 0,
    "fiscalOverageCents" INTEGER NOT NULL DEFAULT 25,
    "adds" TEXT[],
    "highlights" TEXT[],
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Plan_status_rank_idx" ON "Plan"("status", "rank");

-- CreateIndex
CREATE INDEX "PlanVersion_planId_effectiveFrom_idx" ON "PlanVersion"("planId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "PlanVersion_planId_version_key" ON "PlanVersion"("planId", "version");

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planRefId_fkey" FOREIGN KEY ("planRefId") REFERENCES "Plan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planVersionId_fkey" FOREIGN KEY ("planVersionId") REFERENCES "PlanVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanVersion" ADD CONSTRAINT "PlanVersion_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

