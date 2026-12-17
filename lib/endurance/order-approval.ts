import "server-only";
import { prisma, orgTx } from "@/lib/db";
import { money } from "./money";
import { getPurchaseSettings } from "./purchase-docs";
import { aprovadorCobre, estadoAprovacao, type EstadoAprovacao } from "./purchase-rules";

// ---------------------------------------------------------------------------
// Aprovação de PEDIDO de compra, configurável por empresa (D65).
//
// Antes só a solicitação tinha aprovação (por faixas fixas no código), e o
// pedido criado direto já nascia "enviado" — sem passar por ninguém. Agora:
//   - a empresa liga a aprovação e define: até quanto aprova sozinho, quantas
//     aprovações, quem aprova e até que valor;
//   - pedido pendente fica "aguardando_aprovacao" e NÃO pode ser enviado nem
//     confirmado com o fornecedor (o bloqueio é no serviço, não no botão);
//   - toda decisão fica no histórico; "ajuste" devolve o pedido e zera as
//     aprovações anteriores.
// ---------------------------------------------------------------------------

export type DecisaoPedido = "aprovado" | "reprovado" | "ajuste";

export async function estadoDoPedido(
  org: string,
  orderId: string,
): Promise<{ estado: EstadoAprovacao; total: number } | null> {
  const [o, cfg, dec] = await Promise.all([
    prisma.purchaseOrder.findUnique({ where: { id: orderId }, select: { organizationId: true, total: true, costCenterId: true, items: { select: { productId: true } } } }),
    getPurchaseSettings(org),
    prisma.purchaseOrderApproval.findMany({
      where: { organizationId: org, orderId },
      select: { decisao: true, approverId: true, createdAt: true },
    }),
  ]);
  if (!o || o.organizationId !== org) return null;
  const total = money(o.total);
  return { estado: estadoAprovacao(total, (await sempreExige(org, cfg, o)) ? { ...cfg, autoAprovarAte: 0 } : cfg, dec), total };
}

/** Centro de custo ou categoria que nunca passa pela aprovação automática (D70). */
async function sempreExige(
  org: string,
  cfg: Awaited<ReturnType<typeof getPurchaseSettings>>,
  o: { costCenterId: string | null; items: { productId: string | null }[] },
): Promise<boolean> {
  if (!cfg.exigeAprovacao) return false;
  if (o.costCenterId && cfg.centrosObrigatorios.includes(o.costCenterId)) return true;
  const ids = o.items.map((i) => i.productId).filter((x): x is string => Boolean(x));
  if (!cfg.categoriasObrigatorias.length || !ids.length) return false;
  return (
    (await prisma.product.count({
      where: { organizationId: org, id: { in: ids }, category: { in: cfg.categoriasObrigatorias } },
    })) > 0
  );
}

/**
 * Aprova vários pedidos. Cada um passa pelas MESMAS regras do clique individual
 * (alçada, aprovações múltiplas): o que não puder fica de fora, com o motivo.
 */
export async function aprovarEmLote(
  org: string,
  ids: string[],
  actor: { id: string; name: string; fullAccess: boolean },
) {
  const aprovados: string[] = [];
  const pendentes: string[] = [];
  const recusados: { id: string; error: string }[] = [];
  for (const id of [...new Set(ids ?? [])].slice(0, 50)) {
    const r = await decidirPedido(org, id, "aprovado", "Aprovado em lote", actor);
    if (!r.ok) recusados.push({ id, error: r.error });
    else (r.estado === "aprovada" ? aprovados : pendentes).push(id);
  }
  return { aprovados, pendentes, recusados };
}

/** O pedido pode ir ao fornecedor? (usado por enviar/confirmar) */
export async function liberadoParaFornecedor(
  org: string,
  orderId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const e = await estadoDoPedido(org, orderId);
  if (!e) return { ok: false, error: "Pedido não encontrado." };
  if (e.estado === "pendente")
    return { ok: false, error: "Pedido aguardando aprovação — não pode ser enviado ao fornecedor." };
  if (e.estado === "reprovada") return { ok: false, error: "Pedido reprovado." };
  return { ok: true };
}

/**
 * Aplica a política a um pedido recém-criado (ou ajustado): pendente vira
 * "aguardando_aprovacao"; abaixo do automático, registra a aprovação
 * automática no histórico.
 */
export async function aplicarPolitica(org: string, orderId: string): Promise<EstadoAprovacao | null> {
  const e = await estadoDoPedido(org, orderId);
  if (!e) return null;
  if (e.estado === "pendente")
    await prisma.purchaseOrder.update({
      where: { id: orderId },
      data: { status: "aguardando_aprovacao", approvedAt: null },
    });
  else if (e.estado === "automatica") {
    await prisma.purchaseOrderApproval.create({
      data: {
        organizationId: org,
        orderId,
        decisao: "automatico",
        approverName: "Aprovação automática",
        note: "Valor abaixo do limite de aprovação automática.",
      },
    });
    await prisma.purchaseOrder.update({ where: { id: orderId }, data: { approvedAt: new Date() } });
  }
  return e.estado;
}

export async function decidirPedido(
  org: string,
  orderId: string,
  decisao: DecisaoPedido,
  note: string,
  actor: { id: string; name: string; fullAccess: boolean },
): Promise<{ ok: true; estado: EstadoAprovacao } | { ok: false; error: string }> {
  if (!["aprovado", "reprovado", "ajuste"].includes(decisao))
    return { ok: false, error: "Decisão inválida." };
  const o = await prisma.purchaseOrder.findUnique({ where: { id: orderId } });
  if (!o || o.organizationId !== org) return { ok: false, error: "Pedido não encontrado." };
  if (o.status !== "aguardando_aprovacao")
    return { ok: false, error: "Este pedido não está aguardando aprovação." };
  if ((decisao === "reprovado" || decisao === "ajuste") && note.trim().length < 5)
    return { ok: false, error: "Explique o motivo para o solicitante." };

  // Quem aprova: os aprovadores cadastrados (com limite). Sem nenhum
  // cadastrado, dono/administrador decide — senão o pedido ficaria órfão.
  const aprovadores = await prisma.purchaseApprover.findMany({ where: { organizationId: org } });
  const eu = aprovadores.find((a) => a.userId === actor.id);
  if (aprovadores.length > 0 && !eu)
    return { ok: false, error: "Você não está entre os aprovadores de compras." };
  if (aprovadores.length === 0 && !actor.fullAccess)
    return { ok: false, error: "Só o administrador aprova enquanto não houver aprovadores cadastrados." };
  if (decisao === "aprovado" && eu && !aprovadorCobre(money(eu.limite), money(o.total)))
    return {
      ok: false,
      error: `Seu limite de aprovação é ${money(eu.limite).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}.`,
    };

  await prisma.purchaseOrderApproval.create({
    data: {
      organizationId: org,
      orderId,
      decisao,
      approverId: actor.id,
      approverName: actor.name.slice(0, 120),
      note: note.trim().slice(0, 300),
    },
  });
  const e = (await estadoDoPedido(org, orderId))!;
  const novoStatus =
    decisao === "ajuste"
      ? "aberto"
      : e.estado === "aprovada"
        ? "aberto"
        : e.estado === "reprovada"
          ? "reprovado"
          : "aguardando_aprovacao";
  await prisma.purchaseOrder.update({
    where: { id: orderId },
    data: {
      status: novoStatus,
      approvedAt: e.estado === "aprovada" ? new Date() : null,
    },
  });
  return { ok: true, estado: decisao === "ajuste" ? "pendente" : e.estado };
}

/** Pedido ajustado volta para aprovação (as decisões antigas deixam de valer). */
export async function reenviarParaAprovacao(org: string, orderId: string, actorName: string) {
  const o = await prisma.purchaseOrder.findUnique({ where: { id: orderId }, select: { organizationId: true, status: true } });
  if (!o || o.organizationId !== org) return { ok: false as const, error: "Pedido não encontrado." };
  if (o.status !== "aberto" && o.status !== "reprovado")
    return { ok: false as const, error: "Só pedidos em rascunho ou reprovados voltam para aprovação." };
  await prisma.purchaseOrderApproval.create({
    data: { organizationId: org, orderId, decisao: "ajuste", approverName: actorName, note: "Reenviado para aprovação." },
  });
  // Reprovado volta a rascunho antes da política: se ela dispensar ou aprovar
  // sozinha, o pedido não pode continuar "reprovado".
  await prisma.purchaseOrder.update({ where: { id: orderId }, data: { status: "aberto", approvedAt: null } });
  const estado = await aplicarPolitica(org, orderId);
  return { ok: true as const, estado };
}

export interface AjustePedido {
  itens: { id: string; quantity: number; unitCost: number }[];
  frete: number;
  desconto: number;
}

/**
 * Ajusta um pedido que ainda não saiu (rascunho ou reprovado). Qualquer
 * mudança zera as aprovações: senão daria para aprovar um valor e trocar depois.
 */
export async function ajustarPedido(org: string, orderId: string, a: AjustePedido, actorName: string) {
  const o = await prisma.purchaseOrder.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!o || o.organizationId !== org) return { ok: false as const, error: "Pedido não encontrado." };
  if (o.status !== "aberto" && o.status !== "reprovado")
    return { ok: false as const, error: "Só dá para ajustar pedido em rascunho ou reprovado." };
  const novo = new Map(a.itens.map((i) => [i.id, i]));
  const itens = o.items.map((i) => {
    const n = novo.get(i.id);
    return { id: i.id, quantity: n ? Number(n.quantity) : i.quantity, cents: Math.round((n ? Number(n.unitCost) : money(i.unitCost)) * 100) };
  });
  if (itens.some((i) => !Number.isInteger(i.quantity) || i.quantity < 0 || !Number.isFinite(i.cents) || i.cents < 0))
    return { ok: false as const, error: "Quantidade ou custo inválido." };
  const ficam = itens.filter((i) => i.quantity > 0);
  if (!ficam.length) return { ok: false as const, error: "O pedido precisa de ao menos um item." };
  const sub = ficam.reduce((t, i) => t + i.quantity * i.cents, 0);
  const frete = Math.max(0, Math.round((Number(a.frete) || 0) * 100));
  const desconto = Math.min(sub, Math.max(0, Math.round((Number(a.desconto) || 0) * 100)));
  const mudou = await orgTx(org, async (tx) => {
    const r = await tx.purchaseOrder.updateMany({
      where: { id: orderId, organizationId: org, status: o.status },
      data: { total: (sub + frete - desconto) / 100, frete: frete / 100, desconto: desconto / 100, status: "aberto", approvedAt: null },
    });
    if (!r.count) return false;
    // Na MESMA transação: valor novo nunca convive com aprovação antiga.
    await tx.purchaseOrderApproval.create({
      data: { organizationId: org, orderId, decisao: "ajuste", approverName: actorName, note: "Pedido ajustado." },
    });
    await tx.purchaseOrderItem.deleteMany({ where: { orderId, id: { in: itens.filter((i) => i.quantity === 0).map((i) => i.id) } } });
    for (const i of ficam)
      await tx.purchaseOrderItem.update({ where: { id: i.id }, data: { quantity: i.quantity, unitCost: i.cents / 100 } });
    return true;
  });
  if (!mudou) return { ok: false as const, error: "O pedido mudou de situação. Recarregue a página." };
  return { ok: true as const, estado: await aplicarPolitica(org, orderId) };
}

export async function historicoAprovacao(org: string, orderId: string) {
  const rows = await prisma.purchaseOrderApproval.findMany({
    where: { organizationId: org, orderId },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({
    decisao: r.decisao,
    por: r.approverName,
    nota: r.note,
    em: r.createdAt.toISOString(),
  }));
}

// ---- Configuração (administração) ----

export interface PoliticaInput {
  exigeAprovacao: boolean;
  autoAprovarAte: number;
  aprovacoesNecessarias: number;
  toleranciaQtdPct: number;
  toleranciaValorPct: number;
  bloquearDivergenciaQtd: boolean;
  bloquearDivergenciaValor: boolean;
  cienciaAutomatica: boolean;
  /** Entrada fiscal antes da conferência física, no estoque bloqueado (D67). */
  entradaAntecipada?: boolean;
  centrosObrigatorios?: string[];
  categoriasObrigatorias?: string[];
}

export async function salvarPolitica(org: string, p: PoliticaInput) {
  const pct = (v: number) => Math.max(0, Math.min(5000, Math.round((Number(v) || 0) * 100)));
  const data = {
    exigeAprovacao: Boolean(p.exigeAprovacao),
    autoAprovarAte: Math.max(0, Math.round((Number(p.autoAprovarAte) || 0) * 100) / 100),
    aprovacoesNecessarias: Math.max(1, Math.min(5, Math.trunc(Number(p.aprovacoesNecessarias) || 1))),
    toleranciaQtdBps: pct(p.toleranciaQtdPct),
    toleranciaValorBps: pct(p.toleranciaValorPct),
    bloquearDivergenciaQtd: Boolean(p.bloquearDivergenciaQtd),
    bloquearDivergenciaValor: Boolean(p.bloquearDivergenciaValor),
    cienciaAutomatica: Boolean(p.cienciaAutomatica),
    entradaAntecipada: Boolean(p.entradaAntecipada),
    centrosObrigatorios: (
      await prisma.costCenter.findMany({
        where: { organizationId: org, id: { in: (p.centrosObrigatorios ?? []).slice(0, 200) } },
        select: { id: true },
      })
    ).map((c) => c.id),
    categoriasObrigatorias: [...new Set((p.categoriasObrigatorias ?? []).map((c) => String(c).trim()).filter(Boolean))].slice(0, 200),
  };
  await prisma.purchaseSettings.upsert({
    where: { organizationId: org },
    create: { organizationId: org, ...data },
    update: data,
  });
  return { ok: true as const };
}

export async function listarAprovadores(org: string) {
  const [aprov, users] = await Promise.all([
    prisma.purchaseApprover.findMany({ where: { organizationId: org } }),
    prisma.user.findMany({
      where: { organizationId: org, status: { not: "blocked" } },
      select: { id: true, name: true, email: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const lim = new Map(aprov.map((a) => [a.userId, money(a.limite)]));
  return users.map((u) => ({
    userId: u.id,
    name: u.name,
    email: u.email,
    aprovador: lim.has(u.id),
    limite: lim.get(u.id) ?? 0,
  }));
}

export async function salvarAprovador(org: string, userId: string, aprovador: boolean, limite: number) {
  const u = await prisma.user.findFirst({ where: { id: userId, organizationId: org }, select: { id: true } });
  if (!u) return { ok: false as const, error: "Usuário não encontrado." };
  if (!aprovador) {
    await prisma.purchaseApprover.deleteMany({ where: { organizationId: org, userId } });
    return { ok: true as const };
  }
  const l = Math.max(0, Math.round((Number(limite) || 0) * 100) / 100);
  await prisma.purchaseApprover.upsert({
    where: { organizationId_userId: { organizationId: org, userId } },
    create: { organizationId: org, userId, limite: l },
    update: { limite: l },
  });
  return { ok: true as const };
}
