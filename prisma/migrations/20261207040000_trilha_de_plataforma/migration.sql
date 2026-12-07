-- Trilha de auditoria da plataforma. Aditiva: cria tabela, não toca em nada.
--
-- RLS habilitado e FORÇADO sem política nenhuma. Não é esquecimento: é a
-- forma de negar a tabela ao papel restrito do app. Sem política, a cláusula
-- de linha nunca é satisfeita e `endurance_app` lê zero linhas, mesmo com o
-- GRANT que as DEFAULT PRIVILEGES dão a toda tabela nova. O papel dono tem
-- BYPASSRLS e continua lendo tudo — é por ele que o painel entra.
CREATE TABLE IF NOT EXISTS "PlatformAuditLog" (
  "id"         TEXT NOT NULL,
  "actorId"    TEXT,
  "actorEmail" TEXT NOT NULL,
  "actorName"  TEXT NOT NULL DEFAULT '',
  "action"     TEXT NOT NULL,
  "detail"     TEXT NOT NULL DEFAULT '',
  "targetId"   TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PlatformAuditLog_createdAt_idx"
  ON "PlatformAuditLog" ("createdAt");
CREATE INDEX IF NOT EXISTS "PlatformAuditLog_action_createdAt_idx"
  ON "PlatformAuditLog" ("action", "createdAt");

ALTER TABLE "PlatformAuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlatformAuditLog" FORCE ROW LEVEL SECURITY;
