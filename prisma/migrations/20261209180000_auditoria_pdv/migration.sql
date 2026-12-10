-- Auditoria do PDV (D64).
--
-- ADITIVA: três colunas com DEFAULT/nulas em "Sale" e um índice único
-- parcial em "CashSession". Não altera dado existente. Pode ser aplicada
-- ANTES do deploy (DEPLOY §7): o código antigo ignora as colunas, e o índice
-- só recusa o que já era erro (dois caixas abertos para o mesmo operador).
--
-- Pré-condição verificada em 09/12 no staging e na produção: nenhum operador
-- com mais de um caixa aberto (o índice falharia se houvesse).
--
-- Rollback (só se o código novo NÃO estiver no ar):
--   DROP INDEX endurance_main."CashSession_um_aberto_por_operador";
--   ALTER TABLE endurance_main."Sale"
--     DROP COLUMN "canceledAt", DROP COLUMN "cancelReason", DROP COLUMN "canceledByName";

ALTER TABLE endurance_main."Sale"
  ADD COLUMN IF NOT EXISTS "canceledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "cancelReason" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "canceledByName" TEXT NOT NULL DEFAULT '';

-- Um caixa ABERTO por operador. Antes, "abrir caixa" lia e depois criava:
-- dois cliques (ou duas abas) abriam dois caixas, e as vendas se dividiam
-- entre eles. Índice parcial: o Prisma não o descreve no schema, por isso
-- vive só aqui.
CREATE UNIQUE INDEX IF NOT EXISTS "CashSession_um_aberto_por_operador"
  ON endurance_main."CashSession"("organizationId", "userId")
  WHERE "status" = 'aberto';
