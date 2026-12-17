import { prismaAdmin } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { clientIp, hit } from "@/lib/rate-limit";
import { gerarPdfOrcamento } from "@/lib/endurance/quote-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const aviso = (status: number, texto: string) =>
  new Response(texto, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });

/**
 * Link que vai ao CLIENTE (WhatsApp, e-mail). Público por necessidade: quem
 * recebe não tem conta. A defesa é o token (192 bits) e o limite por IP. Só
 * leitura; reabrir ou cancelar o orçamento apaga o token.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const v = await hit(`orcamento:${await clientIp()}`, 60, 60_000);
  if (!v.ok) return aviso(429, "Muitos acessos. Tente de novo em um minuto.");
  if (!/^[\w-]{32}$/.test(token)) return aviso(404, "Orçamento não encontrado.");
  // Sem sessão: o papel dono descobre a empresa; o resto roda no escopo dela.
  const q = await prismaAdmin.salesQuote.findUnique({
    where: { shareToken: token },
    select: { id: true, organizationId: true },
  });
  const r = q ? await comEscopo(q.organizationId, () => gerarPdfOrcamento(q.organizationId, q.id)) : null;
  if (!r) return aviso(404, "Este link não vale mais. Peça um novo a quem enviou o orçamento.");
  return new Response(new Uint8Array(r.pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${r.nome}"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
