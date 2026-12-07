import { NextResponse } from "next/server";
import { getHealthReport } from "@/lib/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Health check para uptime externo. Retorna 200 se o app + banco estão de pé,
 * 503 se algum dependente crítico caiu. A lógica vive em lib/health.ts e é
 * compartilhada com a página pública /status.
 */
export async function GET() {
  const start = Date.now();
  const report = await getHealthReport();
  const db = report.checks.find((c) => c.key === "database");
  const catalogo = report.checks.find((c) => c.key === "catalogo");
  const detalhe = (k: string) =>
    report.checks.find((c) => c.key === k)?.detail ?? "desconhecido";

  return NextResponse.json(
    {
      status: report.ok ? "ok" : "degraded",
      db: { ok: db?.level === "ok", latencyMs: db?.latencyMs ?? -1 },
      // De fora, catálogo do banco e recuo ao TypeScript são indistinguíveis:
      // /precos responde 200 nos dois. Aqui não.
      catalogo: catalogo?.detail ?? "desconhecido",
      // As dependências que degradam em silêncio. Sem isto, a única forma de
      // saber se o bucket, o Redis e o Sentry estão configurados era abrir o
      // painel de variáveis do Vercel — e o registro de impedimentos ficou
      // 148 dias dizendo que faltavam credenciais que já estavam lá.
      storage: detalhe("storage"),
      cache: detalhe("cache"),
      observabilidade: detalhe("observabilidade"),
      uptimeSec: report.uptimeSec,
      version: report.version,
      responseMs: Date.now() - start,
    },
    {
      status: report.ok ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
