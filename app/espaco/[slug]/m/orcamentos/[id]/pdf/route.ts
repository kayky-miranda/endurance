import { NextResponse } from "next/server";
import { getSession, sessionHasPermission } from "@/lib/auth";
import { detalheOrcamento } from "@/lib/endurance/sales-quotes";
import { gerarPdfOrcamento } from "@/lib/endurance/quote-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PDF do orçamento para quem está logado. `?baixar=1` força o download. */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const s = await getSession();
  if (!s || s.slug !== slug || !sessionHasPermission(s, "quotes.manage"))
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  // Mesma visibilidade da tela: vendedor sem "ver tudo" só abre o próprio.
  const q = await detalheOrcamento(
    { org: s.org, sub: s.sub, name: s.name, veTudo: sessionHasPermission(s, "sales.view_all") },
    id,
  );
  const r = q ? await gerarPdfOrcamento(s.org, id) : null;
  if (!r) return NextResponse.json({ error: "Orçamento não encontrado." }, { status: 404 });
  const modo = new URL(req.url).searchParams.get("baixar") ? "attachment" : "inline";
  return new NextResponse(new Uint8Array(r.pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${modo}; filename="${r.nome}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
