-- Cartão obrigatório antes do teste: colunas de meio de pagamento.
--
-- Aditiva e segura de aplicar ANTES do deploy do código: todas as colunas são
-- anuláveis ou têm padrão, e o código antigo simplesmente as ignora. A
-- mudança de DEFAULT do status vive na migração seguinte justamente para
-- poder ser aplicada junto do deploy, e não antes.

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "cardBrand" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "cardLast4" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "firstChargeAt" TIMESTAMP(3),
ADD COLUMN     "paymentMethodAt" TIMESTAMP(3);
