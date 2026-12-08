-- Cobrança avulsa da fatura de ciclo (tarefa 1.9).
--
-- ADITIVA: cinco colunas, todas anuláveis ou com default. Não apaga, não
-- reescreve, não move dado. Faturas existentes ficam "não cobradas", que é o
-- que elas são hoje — nenhuma fatura de ciclo jamais foi cobrada pelo gateway
-- (ver BLOCKERS B9).
--
-- Por que existem: a assinatura recorrente do gateway carrega um valor FIXO, a
-- mensalidade. O que o fechamento calcula além dela — participação no
-- faturamento, excedentes, adicionais, menos crédito — não tinha caminho até o
-- gateway. Estas colunas guardam a cobrança avulsa que leva esse resto, e a
-- reserva que impede o cron de criá-la duas vezes.
ALTER TABLE endurance_main."Invoice"
  ADD COLUMN IF NOT EXISTS "gatewayChargeId" TEXT,
  ADD COLUMN IF NOT EXISTS "gatewayChargeUrl" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "chargedCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "chargeClaimedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "chargeSkipReason" TEXT NOT NULL DEFAULT '';
