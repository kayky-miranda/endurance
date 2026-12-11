import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { hasPermission } from "@/lib/endurance/permissions";
import { lerAnexo } from "@/lib/endurance/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Anexo privado de compras — só a empresa dona lê (404 para as outras). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string; id: string }> },
) {
  const { slug, id } = await params;
  const s = await getSession();
  if (!s || s.slug !== slug) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  if (!hasPermission(s.role, s.permissions, "purchasing.request"))
    return NextResponse.json({ error: "Sem permissão." }, { status: 403 });
  const a = await lerAnexo(s.org, id);
  if (!a) return NextResponse.json({ error: "Anexo não encontrado." }, { status: 404 });
  const inline = a.mime === "application/pdf" || a.mime.startsWith("image/");
  return new NextResponse(new Uint8Array(a.dados), {
    headers: {
      "Content-Type": a.mime,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(a.nome)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
