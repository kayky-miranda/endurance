-- Arquivo dos documentos fiscais CANCELADOS que foram substituídos por uma
-- nova emissão na mesma venda (ABR-02, D59).
--
-- ADITIVA: só cria uma tabela, seus índices e a política de isolamento. Não
-- toca em FiscalDocument nem em dado existente.
--
-- Por que existe: FiscalDocument.saleId é único, e reemitir depois de cancelar
-- fazia upsert por cima da nota cancelada — chave, XML, protocolo e data do
-- cancelamento sumiam. Guardá-los é obrigação de 5 anos.
CREATE TABLE IF NOT EXISTS endurance_main."FiscalDocumentArchive" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "originalId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "modelo" TEXT NOT NULL,
    "serie" INTEGER NOT NULL,
    "numero" INTEGER NOT NULL,
    "chave" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "ambiente" TEXT NOT NULL,
    "protocolo" TEXT NOT NULL DEFAULT '',
    "qrCode" TEXT NOT NULL DEFAULT '',
    "xml" TEXT NOT NULL DEFAULT '',
    "valorTotal" DECIMAL(12,2) NOT NULL,
    "motivoCancel" TEXT NOT NULL DEFAULT '',
    "provider" TEXT NOT NULL DEFAULT '',
    "providerRef" TEXT NOT NULL DEFAULT '',
    "danfeUrl" TEXT NOT NULL DEFAULT '',
    "xmlUrlProvider" TEXT NOT NULL DEFAULT '',
    "dataEmissao" TIMESTAMP(3) NOT NULL,
    "dataAutorizacao" TIMESTAMP(3),
    "dataCancel" TIMESTAMP(3),
    "substituidoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "substituidoPorChave" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "FiscalDocumentArchive_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FiscalDocumentArchive_chave_key"
  ON endurance_main."FiscalDocumentArchive"("chave");
CREATE INDEX IF NOT EXISTS "FiscalDocumentArchive_organizationId_saleId_idx"
  ON endurance_main."FiscalDocumentArchive"("organizationId", "saleId");

DO $$ BEGIN
  ALTER TABLE endurance_main."FiscalDocumentArchive"
    ADD CONSTRAINT "FiscalDocumentArchive_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES endurance_main."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Isolamento por empresa NA MESMA migração. Os privilégios padrão do schema
-- dão SELECT ao papel endurance_app em toda tabela nova: sem a política, a
-- tabela nasceria legível por qualquer empresa até alguém rodar apply-rls.
-- Só se a função do RLS já existir (ela existe em staging e produção).
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'endurance_main' AND p.proname = 'current_org'
  ) THEN
    EXECUTE 'ALTER TABLE endurance_main."FiscalDocumentArchive" ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE endurance_main."FiscalDocumentArchive" FORCE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS org_isolation ON endurance_main."FiscalDocumentArchive"';
    EXECUTE 'CREATE POLICY org_isolation ON endurance_main."FiscalDocumentArchive" '
         || 'USING ("organizationId" = endurance_main.current_org()) '
         || 'WITH CHECK ("organizationId" = endurance_main.current_org())';
  END IF;
END $$;
