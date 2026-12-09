-- NFC-e no ato da venda (D63).
--
-- ADITIVA: duas colunas com DEFAULT e duas tabelas novas. Não altera nem apaga
-- dado existente, e o código antigo ignora tudo o que esta migração cria —
-- pode ser aplicada ANTES do deploy (DEPLOY §7).
--
--   FiscalConfig.nfceAutomatica  opt-in da emissão automática no PDV (false)
--   Sale.consumerDoc             "CPF na nota?" informado no caixa ('')
--   FiscalEmission               fila/estado da emissão de cada venda
--   FiscalEvent                  histórico fiscal (auditoria)
--
-- Rollback (só se o código novo NÃO estiver no ar):
--   DROP TABLE endurance_main."FiscalEvent";
--   DROP TABLE endurance_main."FiscalEmission";
--   ALTER TABLE endurance_main."Sale" DROP COLUMN "consumerDoc";
--   ALTER TABLE endurance_main."FiscalConfig" DROP COLUMN "nfceAutomatica";

ALTER TABLE endurance_main."FiscalConfig"
  ADD COLUMN IF NOT EXISTS "nfceAutomatica" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE endurance_main."Sale"
  ADD COLUMN IF NOT EXISTS "consumerDoc" TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS endurance_main."FiscalEmission" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "modelo" TEXT NOT NULL DEFAULT '65',
    "status" TEXT NOT NULL DEFAULT 'pendente',
    "origem" TEXT NOT NULL DEFAULT 'auto',
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "sequencia" INTEGER NOT NULL DEFAULT 1,
    "ultimoErro" TEXT NOT NULL DEFAULT '',
    "lockedAt" TIMESTAMP(3),
    "proximaTentativa" TIMESTAMP(3),
    "docId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FiscalEmission_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS endurance_main."FiscalEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "detalhe" TEXT NOT NULL DEFAULT '',
    "modelo" TEXT NOT NULL DEFAULT '65',
    "actorName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FiscalEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FiscalEmission_saleId_key"
  ON endurance_main."FiscalEmission"("saleId");
CREATE INDEX IF NOT EXISTS "FiscalEmission_organizationId_status_idx"
  ON endurance_main."FiscalEmission"("organizationId", "status");
CREATE INDEX IF NOT EXISTS "FiscalEmission_status_proximaTentativa_idx"
  ON endurance_main."FiscalEmission"("status", "proximaTentativa");
CREATE INDEX IF NOT EXISTS "FiscalEvent_organizationId_saleId_idx"
  ON endurance_main."FiscalEvent"("organizationId", "saleId");
CREATE INDEX IF NOT EXISTS "FiscalEvent_organizationId_createdAt_idx"
  ON endurance_main."FiscalEvent"("organizationId", "createdAt");

DO $$ BEGIN
  ALTER TABLE endurance_main."FiscalEmission"
    ADD CONSTRAINT "FiscalEmission_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES endurance_main."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE endurance_main."FiscalEmission"
    ADD CONSTRAINT "FiscalEmission_saleId_fkey"
    FOREIGN KEY ("saleId") REFERENCES endurance_main."Sale"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE endurance_main."FiscalEvent"
    ADD CONSTRAINT "FiscalEvent_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES endurance_main."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Isolamento por empresa NA MESMA migração (mesmo padrão da D59): sem a
-- política, as tabelas nasceriam legíveis por qualquer empresa sob o papel
-- endurance_app até alguém rodar apply-rls.
DO $$
DECLARE t TEXT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'endurance_main' AND p.proname = 'current_org'
  ) THEN
    FOREACH t IN ARRAY ARRAY['FiscalEmission', 'FiscalEvent'] LOOP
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
