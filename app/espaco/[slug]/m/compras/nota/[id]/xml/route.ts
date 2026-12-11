import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** XML do documento de entrada — só para a empresa dona (404 para as outras). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string; id: string }> },
) {
  const { slug, id } = await params;
  const s = await getSession();
  if (!s || s.slug !== slug) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  const d = await prisma.importedInvoice.findUnique({
    where: { id },
    select: { organizationId: true, chave: true, modelo: true, xml: true },
  });
  if (!d || d.organizationId !== s.org || !d.xml)
    return NextResponse.json({ error: "XML não disponível." }, { status: 404 });
  return new NextResponse(d.xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${d.modelo === "57" ? "CTe" : "NFe"}${d.chave}.xml"`,
      "Cache-Control": "private, no-store",
    },
  });
}
