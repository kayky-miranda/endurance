import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { retomarPendentesGlobal } from "@/lib/endurance/fiscal-emission";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Rede de segurança da emissão no ato da venda (D63): transmite as notas que
 * ficaram pendentes ou sem comunicação e cuja próxima tentativa já venceu.
 *
 * A retomada principal acontece ao abrir o PDV e a central fiscal (`after()`),
 * que é quando a empresa está operando. Este cron cobre o caso da loja que
 * vendeu, teve a SEFAZ fora e não abriu mais o sistema.
 *
 * Agenda diária porque o plano atual da Vercel só aceita cron diário. Em um
 * plano que permita, `*\/10 * * * *` encurta a espera (ver DEPLOY).
 */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req))
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  const r = await retomarPendentesGlobal(50);
  logger.info("cron fiscal-retry", r);
  return NextResponse.json({ ok: true, ...r });
}
