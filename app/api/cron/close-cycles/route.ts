import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { logger } from "@/lib/logger";
import { fecharCiclosVencidos } from "@/lib/endurance/cycle-close";
import { cobrarFaturasPendentes } from "@/lib/endurance/invoice-charge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cron diário: fecha os ciclos vencidos e emite a fatura de cada um.
 *
 * O fechamento emite com status `pendente` e NÃO cobra. Depois dele, o
 * serviço de cobrança (`invoice-charge.ts`) leva a parte avulsa ao gateway —
 * desligado por padrão, ligado por `BILLING_CHARGE_INVOICES=true`. Separar as
 * duas coisas é o que permite o ciclo fechar em ambiente sem credencial de
 * pagamento, e o que evita que uma falha no gateway deixe o ciclo sem fatura.
 *
 * Rodar duas vezes no mesmo dia é inofensivo: o índice único em
 * (organizationId, cycleKey) garante uma fatura por ciclo. Uma assinatura
 * atrasada recupera UM ciclo por execução, até alcançar o presente — ciclo
 * consumido e não faturado é ciclo devido, e emitir todos de uma vez numa só
 * execução daria ao cliente um punhado de faturas no mesmo minuto.
 *
 * Horário sugerido: 0 5 * * * (05:00 UTC = 02:00 BRT), depois do
 * `expire-trials` das 04:00 — assinatura que acabou de virar `past_due` já
 * entra neste laço no mesmo dia.
 */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req))
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const inicio = Date.now();
  const r = await fecharCiclosVencidos(new Date());

  // Erro por organização é registrado, não propagado: mil clientes não podem
  // ficar sem cobrança por causa de um registro ruim.
  for (const e of r.erros)
    logger.error("close-cycles: falha ao fechar ciclo", {
      orgId: e.orgId,
      erro: e.erro,
    });

  // Cobrança da parte avulsa das faturas (1.9). DESLIGADA por padrão: sem
  // BILLING_CHARGE_INVOICES=true devolve `desligado` sem tocar em nada. Roda
  // depois do fechamento para pegar no mesmo dia a fatura que acabou de nascer;
  // uma falha aqui não desfaz fechamento nenhum.
  const c = await cobrarFaturasPendentes();
  for (const e of c.erros)
    logger.error("close-cycles: falha ao cobrar fatura", {
      invoiceId: e.invoiceId,
      erro: e.erro,
    });

  logger.info("close-cycles concluído", {
    ...r,
    erros: r.erros.length,
    cobranca: { ...c, erros: c.erros.length },
    ms: Date.now() - inicio,
  });

  return NextResponse.json({
    ok: true,
    fechadas: r.fechadas,
    jaFechadas: r.jaFechadas,
    ignoradas: r.ignoradas,
    erros: r.erros.length,
    cobranca: {
      desligado: c.desligado,
      cobradas: c.cobradas,
      ignoradas: c.ignoradas,
      erros: c.erros.length,
    },
  });
}
