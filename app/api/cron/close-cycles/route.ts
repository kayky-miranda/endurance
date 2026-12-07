import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { logger } from "@/lib/logger";
import { fecharCiclosVencidos } from "@/lib/endurance/cycle-close";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cron diário: fecha os ciclos vencidos e emite a fatura de cada um.
 *
 * Emite com status `pendente` e NÃO cobra — quem fala com o gateway é o
 * serviço de cobrança. Separar as duas coisas é o que permite o ciclo fechar
 * em ambiente sem credencial de pagamento, e o que evita que uma falha no
 * gateway deixe o ciclo sem fatura.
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

  logger.info("close-cycles concluído", {
    ...r,
    erros: r.erros.length,
    ms: Date.now() - inicio,
  });

  return NextResponse.json({
    ok: true,
    fechadas: r.fechadas,
    jaFechadas: r.jaFechadas,
    ignoradas: r.ignoradas,
    erros: r.erros.length,
  });
}
