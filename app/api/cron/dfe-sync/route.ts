import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { sincronizarDfeGlobal } from "@/lib/endurance/dfe-service";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Captura diária de DF-e (D65): notas e CT-e emitidos contra o CNPJ de cada
 * empresa com o provedor real configurado. Rede de segurança — a captura
 * principal acontece ao abrir o quadro de compras (de hora em hora no máximo).
 */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req))
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  const r = await sincronizarDfeGlobal();
  logger.info("cron dfe-sync", r);
  return NextResponse.json({ ok: true, ...r });
}
