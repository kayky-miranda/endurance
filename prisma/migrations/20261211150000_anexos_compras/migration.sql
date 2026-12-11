-- Anexos privados de compras (D65). ADITIVA: uma tabela nova + política de
-- isolamento. Rollback: DROP TABLE endurance_main."Attachment";
CREATE TABLE IF NOT EXISTS endurance_main."Attachment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "entidade" TEXT NOT NULL,
    "entidadeId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "tamanho" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "autor" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Attachment_organizationId_entidade_entidadeId_idx"
  ON endurance_main."Attachment"("organizationId", "entidade", "entidadeId");
DO $$ BEGIN
  ALTER TABLE endurance_main."Attachment"
    ADD CONSTRAINT "Attachment_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES endurance_main."Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'endurance_main' AND p.proname = 'current_org'
  ) THEN
    EXECUTE 'ALTER TABLE endurance_main."Attachment" ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE endurance_main."Attachment" FORCE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS org_isolation ON endurance_main."Attachment"';
    EXECUTE 'CREATE POLICY org_isolation ON endurance_main."Attachment" '
         || 'USING ("organizationId" = endurance_main.current_org()) '
         || 'WITH CHECK ("organizationId" = endurance_main.current_org())';
  END IF;
END $$;
