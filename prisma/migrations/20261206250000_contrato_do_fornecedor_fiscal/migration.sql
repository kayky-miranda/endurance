-- CreateTable
CREATE TABLE "FiscalSupplierContract" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "plano" TEXT NOT NULL,
    "mensalidadeCents" INTEGER NOT NULL,
    "franquiaDocumentos" INTEGER NOT NULL,
    "custoExcedenteMillicents" INTEGER NOT NULL,
    "contratado" BOOLEAN NOT NULL DEFAULT false,
    "vigenteDe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "vigenteAte" TIMESTAMP(3),
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FiscalSupplierContract_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FiscalSupplierContract_provider_vigenteDe_idx" ON "FiscalSupplierContract"("provider", "vigenteDe");

