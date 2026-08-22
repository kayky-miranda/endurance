import { redirect } from "next/navigation";
import { prismaAdmin } from "@/lib/db";
import { hashToken } from "@/lib/tokens";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

/**
 * Confirma o e-mail via link enviado por e-mail. Single-use, redireciona para
 * /entrar com flag de sucesso (ou /verificar-email?erro=... se inválido).
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  if (!token) redirect("/entrar?verify=missing");

  // Conexão dono do começo ao fim: isto roda ANTES de existir sessão, e a
  // consulta do token é justamente o que revela de quem é o link. A tabela de
  // token nem tem política — não há empresa para comparar antes de saber o
  // usuário. O que protege aqui é o token ser um segredo de uso único, com
  // prazo, guardado por hash; o escopo do RLS não teria o que carimbar.
  const tokenHash = hashToken(token);
  const found = await prismaAdmin.emailVerifyToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      email: true,
      usedAt: true,
      expiresAt: true,
    },
  });

  if (!found) redirect("/entrar?verify=invalid");
  if (found.usedAt) redirect("/entrar?verify=used");
  if (found.expiresAt < new Date()) redirect("/entrar?verify=expired");

  await prismaAdmin.$transaction([
    prismaAdmin.user.update({
      where: { id: found.userId },
      data: { emailVerifiedAt: new Date() },
    }),
    prismaAdmin.emailVerifyToken.update({
      where: { id: found.id },
      data: { usedAt: new Date() },
    }),
  ]);

  logger.info("E-mail verificado", { userId: found.userId });
  redirect("/entrar?verify=ok");
}
