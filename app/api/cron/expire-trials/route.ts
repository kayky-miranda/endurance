import { NextResponse } from "next/server";
import { prismaAdmin } from "@/lib/db";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cron diário: move Subscriptions com trial expirado para `past_due`.
 *
 * Por que `past_due` em vez de `canceled`?
 *  - past_due é o estado "tem que regularizar"; ainda permite o usuário
 *    abrir o app, ver dados, fazer upgrade. canceled é encerramento.
 *  - O gate `assertSubscriptionActive` já bloqueia mutações sensíveis em
 *    past_due — então o efeito comercial é o mesmo.
 *
 * Schedule sugerido: 0 4 * * * (04:00 UTC = 01:00 BRT).
 */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req))
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  // Conexão dono: uma única varredura que cruza TODAS as empresas de
  // propósito. Não há empresa a escopar aqui — o filtro é o próprio prazo.
  const now = new Date();

  // SÓ testes SEM cartão viram past_due.
  //
  // Com cartão cadastrado, quem decide o fim do teste é o gateway: ele cobra
  // no vencimento e o webhook promove para `active` (ou para `past_due`, se o
  // cartão recusar). Se este cron bloqueasse essas contas, o cliente seria
  // barrado no dia 7 mesmo com a cobrança aprovada — e a corrida entre o cron
  // e o webhook decidiria quem ganha.
  //
  // O filtro `paymentMethodAt: null` é o que separa os dois mundos: contas
  // antigas, criadas antes do cartão obrigatório, continuam sendo encerradas
  // aqui como sempre foram.
  const expired = await prismaAdmin.subscription.updateMany({
    where: {
      status: "trialing",
      trialEndsAt: { lt: now },
      paymentMethodAt: null,
    },
    data: { status: "past_due" },
  });

  logger.info("Cron: expire-trials", { expired: expired.count });
  return NextResponse.json({
    ok: true,
    expired: expired.count,
    ranAt: now.toISOString(),
  });
}
