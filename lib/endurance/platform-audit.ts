import "server-only";

/**
 * Trilha de auditoria da PLATAFORMA.
 *
 * Separada de `ActivityLog` porque o que ela registra não pertence a nenhuma
 * empresa. Quem edita um preço no painel decide quanto TODOS os clientes
 * pagam no próximo fechamento; gravar isso em `ActivityLog` escrevia na
 * organização do administrador, com duas consequências ruins:
 *
 * 1. a auditoria comercial passava a depender de alguém lembrar em qual
 *    tenant o administrador tinha conta;
 * 2. a trilha de uma empresa CLIENTE ficava com entradas que não são dela,
 *    visíveis para o dono daquela empresa na tela de atividades.
 *
 * O ator é identificado pelo E-MAIL, não pelo id de User: o e-mail é o que
 * autoriza (`PLATFORM_ADMIN_EMAILS`). O id vai junto quando existe, mas a
 * resposta de "quem mudou o preço" não deve morrer porque a linha de User foi
 * removida depois.
 *
 * Escreve com `prismaAdmin` porque a tabela é negada ao papel restrito do app
 * — RLS forçado, política nenhuma. O painel já atravessa empresas por
 * natureza; é o mesmo caminho do cron e do webhook.
 */

import { prismaAdmin as prisma } from "@/lib/db";
import type { SessionPayload } from "@/lib/auth";

type Ator = Pick<SessionPayload, "sub" | "name" | "email">;

/**
 * Grava uma entrada na trilha de plataforma.
 *
 * Best-effort, igual a `logActivity`: falhar ao auditar não pode desfazer uma
 * mudança de preço que já foi gravada. O erro vai para o log do servidor.
 *
 * Convenção de `action`: `<dominio>.<verbo>` (`plan.create`,
 * `plan.version.create`, `plan.status`), para a trilha ser filtrável.
 */
export async function auditarPlataforma(
  ator: Ator,
  action: string,
  detail: string,
  targetId?: string,
): Promise<void> {
  try {
    await prisma.platformAuditLog.create({
      data: {
        actorId: ator.sub || null,
        actorEmail: ator.email,
        actorName: ator.name ?? "",
        action,
        detail,
        targetId: targetId ?? null,
      },
    });
  } catch (e) {
    console.error("[audit-plataforma] falha ao registrar:", e);
  }
}

export interface EntradaDaTrilha {
  id: string;
  actorEmail: string;
  actorName: string;
  action: string;
  detail: string;
  targetId: string | null;
  createdAt: Date;
}

export const LIMITE_DA_TRILHA = 200;

/**
 * Lê a trilha, da mais recente para a mais antiga.
 *
 * O limite é teto, não página: a trilha cresce devagar (uma entrada por
 * edição de catálogo) e a pergunta que se faz dela é sempre sobre o passado
 * recente. Paginação aqui seria complexidade sem demanda.
 */
export async function listarTrilhaDaPlataforma(
  filtro: { action?: string; limite?: number } = {},
): Promise<EntradaDaTrilha[]> {
  const limite = Math.min(
    Math.max(1, filtro.limite ?? LIMITE_DA_TRILHA),
    LIMITE_DA_TRILHA,
  );
  return prisma.platformAuditLog.findMany({
    where: filtro.action ? { action: filtro.action } : undefined,
    orderBy: { createdAt: "desc" },
    take: limite,
    select: {
      id: true,
      actorEmail: true,
      actorName: true,
      action: true,
      detail: true,
      targetId: true,
      createdAt: true,
    },
  });
}

/** Ações distintas já registradas, para montar o filtro da tela. */
export async function acoesRegistradas(): Promise<string[]> {
  const r = await prisma.platformAuditLog.groupBy({
    by: ["action"],
    orderBy: { action: "asc" },
  });
  return r.map((x) => x.action);
}
