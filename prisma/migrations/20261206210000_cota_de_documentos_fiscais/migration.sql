-- Cota de documentos fiscais por plano.
--
-- Aditiva e segura: duas colunas com padrão, nenhuma linha reescrita. Pode ser
-- aplicada antes do deploy — o código antigo simplesmente as ignora.
--
-- `fiscalDocsSince` começa em now() para as assinaturas existentes, então a
-- janela de todas elas passa a contar a partir da aplicação desta migração.
-- É o comportamento desejado: ninguém nasce com a cota já gasta.

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "fiscalDocsUsed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fiscalDocsSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
