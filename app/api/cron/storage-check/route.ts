import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { logger } from "@/lib/logger";
import { verificarStorage } from "@/lib/storage-check";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cron semanal: o bucket ainda grava, devolve e apaga? (B5)
 *
 * Existe porque as credenciais de storage só existem na Vercel, e "variável
 * definida" não é "bucket funcionando". Roda onde elas existem, com o mesmo
 * assinador da aplicação, e repete toda semana: chave revogada depois do
 * primeiro teste também aparece.
 *
 * Grava e apaga UM objeto próprio sob `diagnostico/`. Falha vai para o
 * Sentry como erro — arquivo de cliente que não persiste é perda de dado.
 *
 * Chamada manual: `curl -H "Authorization: Bearer $CRON_SECRET" .../api/cron/storage-check`
 */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req))
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const r = await verificarStorage();

  if (!r.testavel)
    logger.error("storage-check: variáveis de storage ausentes", { faltando: r.faltando });
  else if (!r.ok)
    logger.error("storage-check: o bucket não respondeu como deveria", {
      etapas: r.etapas,
    });
  else logger.info("storage-check: bucket grava, devolve e apaga");

  // Sem o caminho do objeto e sem detalhes do endpoint na resposta: o que
  // interessa a quem chama é se passou e em que etapa parou.
  return NextResponse.json(
    {
      ok: r.ok,
      testavel: r.testavel,
      faltando: r.faltando,
      etapas: r.etapas.map(({ etapa, ok }) => ({ etapa, ok })),
    },
    { status: r.ok ? 200 : 503 },
  );
}
