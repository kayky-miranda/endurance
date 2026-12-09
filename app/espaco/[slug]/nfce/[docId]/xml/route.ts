import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { fetchXmlContent, xmlConfereComDocumento } from "@/lib/endurance/fiscal-xml";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Download do XML de um documento fiscal da empresa logada.
 *
 * Isolamento: o documento é lido por id e a empresa é conferida contra a
 * sessão — id de outra empresa responde 404, igual a id inexistente.
 * Preferência pela cópia própria (retenção legal de 5 anos); sem ela, busca no
 * provedor e confere que o XML é mesmo da chave antes de entregar.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string; docId: string }> },
) {
  const { slug, docId } = await params;
  const session = await getSession();
  if (!session || session.slug !== slug)
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const doc = await prisma.fiscalDocument.findUnique({
    where: { id: docId },
    select: {
      organizationId: true,
      chave: true,
      modelo: true,
      xml: true,
      xmlUrlProvider: true,
    },
  });
  if (!doc || doc.organizationId !== session.org)
    return NextResponse.json({ error: "Documento não encontrado." }, { status: 404 });

  let xml = doc.xml;
  if (!xml && doc.xmlUrlProvider) {
    const baixado = await fetchXmlContent(doc.xmlUrlProvider);
    if (baixado && xmlConfereComDocumento(baixado, doc.chave)) xml = baixado;
  }
  if (!xml)
    return NextResponse.json(
      { error: "O XML deste documento ainda não está disponível." },
      { status: 404 },
    );

  const nome = `${doc.modelo === "55" ? "NFe" : "NFCe"}${doc.chave}.xml`;
  return new NextResponse(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nome}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
