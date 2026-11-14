-- A assinatura passa a nascer em `incomplete`: conta criada, sem cartão e sem
-- teste correndo.
--
-- Separada da migração anterior de propósito. A partir daqui, todo cadastro
-- novo nasce num estado que SÓ o código novo entende — o antigo não conhece
-- `incomplete` e deixaria a conta passar sem contratação. Aplique esta junto
-- do deploy, não antes dele.
--
-- Nenhuma linha existente é reescrita: quem já está em `trialing` continua em
-- `trialing` até o teste acabar.

-- AlterTable
ALTER TABLE "Subscription" ALTER COLUMN "status" SET DEFAULT 'incomplete';
