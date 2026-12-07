import "server-only";

/**
 * Leitura de faturas atravessando empresas — a visão da operação.
 *
 * Serve para a pergunta que ninguém consegue responder hoje sem abrir o banco:
 * o que foi faturado neste ciclo, de quem, e por qual versão de plano. É
 * LEITURA apenas: nada aqui emite, cancela ou altera fatura. Corrigir uma
 * cobrança é um ato comercial com rastro próprio, não um botão de painel.
 *
 * Usa `prismaAdmin` pelo mesmo motivo do `plan-admin`: `Invoice` está sob RLS,
 * e pelo client normal a tela mostraria apenas as faturas da organização do
 * próprio administrador — uma lista curta e plausível, que é o pior tipo de
 * erro.
 */

import { prismaAdmin } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { decimalParaCents } from "./usage-metering";

/**
 * Valor da fatura em centavos, com `amount` como fonte de recuo.
 *
 * `totalCents` nasceu no fechamento por linhas e tem default 0 — toda fatura
 * anterior a ele (troca de plano, por exemplo) guarda o valor só em `amount`
 * (Decimal). Lendo só `totalCents`, a tela mostrava **R$ 0,00 em todas as
 * quatro faturas do staging** e um "A receber: R$ 0,00" que não quer dizer
 * nada. Encontrado na verificação no navegador.
 *
 * A ordem importa: `totalCents` primeiro, porque é a verdade inteira que o
 * motor de preço produz; `amount` só quando não há centavos gravados.
 */
function valorEmCents(f: {
  totalCents: number;
  amount: Prisma.Decimal;
}): number {
  return f.totalCents !== 0 ? f.totalCents : decimalParaCents(f.amount);
}

export interface LinhaDeFatura {
  kind: string;
  descricao: string;
  quantidade: number;
  unitarioCents: number;
  totalCents: number;
}

export interface FaturaParaAdmin {
  id: string;
  number: string;
  organizacao: string;
  slug: string;
  plan: string;
  /** Nome do plano no catálogo do banco. Vazio = plano fora do catálogo. */
  planName: string;
  versao: number | null;
  status: string;
  cycleKey: string | null;
  periodStart: Date;
  periodEnd: Date;
  issuedAt: Date;
  /** Centavos. Vem de `amount` nas faturas anteriores ao fechamento. */
  totalCents: number;
  vendasElegiveisCents: number;
  creditoAplicadoCents: number;
  creditoGeradoCents: number;
  linhas: LinhaDeFatura[];
}

export interface ResumoDeFaturas {
  faturas: number;
  totalCents: number;
  /** Soma das faturas pendentes ou falhadas. */
  aReceberCents: number;
  /** Base de percentual somada — o faturamento declarado dos clientes. */
  vendasElegiveisCents: number;
  /**
   * Participação no faturamento já FATURADA. Enquanto B9 estiver aberto,
   * nada disto vira cobrança: a assinatura recorrente do gateway carrega só
   * o valor fixo. É receita que a fatura promete e o caixa não recebe.
   */
  participacaoCents: number;
}

export interface FiltroDeFaturas {
  /** Chave de ciclo exata (AAAA-MM-DD). */
  cycleKey?: string;
  status?: string;
  planId?: string;
  /** Teto de linhas. Padrão 100. */
  limite?: number;
}

export const LIMITE_PADRAO = 100;

/**
 * Faturas mais recentes primeiro, com as linhas e o nome do plano resolvidos.
 *
 * O nome do plano vem do catálogo do banco numa consulta só, não por fatura:
 * `Invoice.plan` guarda o slug, e mostrar "business" numa tela de operação é
 * tão ruim quanto mostrar "Teste" no portal do cliente — foi exatamente esse
 * o bug da etapa anterior.
 */
export async function listarFaturas(
  filtro: FiltroDeFaturas = {},
): Promise<{ faturas: FaturaParaAdmin[]; resumo: ResumoDeFaturas }> {
  const where: Prisma.InvoiceWhereInput = {};
  if (filtro.cycleKey) where.cycleKey = filtro.cycleKey;
  if (filtro.status) where.status = filtro.status;
  if (filtro.planId) where.plan = filtro.planId;

  const linhas = await prismaAdmin.invoice.findMany({
    where,
    orderBy: [{ issuedAt: "desc" }, { number: "desc" }],
    take: Math.min(filtro.limite ?? LIMITE_PADRAO, 500),
    include: {
      organization: { select: { name: true, slug: true } },
      lines: { orderBy: { ordem: "asc" } },
    },
  });

  const versaoPorId = new Map<string, number>();
  const ids = [
    ...new Set(linhas.map((f) => f.planVersionId).filter(Boolean)),
  ] as string[];
  if (ids.length) {
    const versoes = await prismaAdmin.planVersion.findMany({
      where: { id: { in: ids } },
      select: { id: true, version: true },
    });
    for (const v of versoes) versaoPorId.set(v.id, v.version);
  }

  const nomePorPlano = new Map<string, string>();
  const planos = await prismaAdmin.plan.findMany({
    select: { id: true, name: true },
  });
  for (const p of planos) nomePorPlano.set(p.id, p.name);

  const faturas: FaturaParaAdmin[] = linhas.map((f) => ({
    id: f.id,
    number: f.number,
    organizacao: f.organization.name,
    slug: f.organization.slug,
    plan: f.plan,
    planName: nomePorPlano.get(f.plan) ?? "",
    versao: f.planVersionId ? versaoPorId.get(f.planVersionId) ?? null : null,
    status: f.status,
    cycleKey: f.cycleKey,
    periodStart: f.periodStart,
    periodEnd: f.periodEnd,
    issuedAt: f.issuedAt,
    totalCents: valorEmCents(f),
    vendasElegiveisCents: f.vendasElegiveisCents,
    creditoAplicadoCents: f.creditoAplicadoCents,
    creditoGeradoCents: f.creditoGeradoCents,
    linhas: f.lines.map((l) => ({
      kind: l.kind,
      descricao: l.descricao,
      quantidade: l.quantidade,
      unitarioCents: l.unitarioCents,
      totalCents: l.totalCents,
    })),
  }));

  // O resumo descreve o que está NA TELA, não o universo: somar tudo num
  // painel que mostra 100 linhas faria o total não fechar com a lista, e quem
  // confere na mão perderia a tarde atrás da diferença.
  const resumo: ResumoDeFaturas = {
    faturas: faturas.length,
    totalCents: faturas.reduce((s, f) => s + f.totalCents, 0),
    aReceberCents: faturas
      .filter((f) => f.status !== "paga")
      .reduce((s, f) => s + f.totalCents, 0),
    vendasElegiveisCents: faturas.reduce(
      (s, f) => s + f.vendasElegiveisCents,
      0,
    ),
    // Somado pela LINHA, não recalculado dos bps: o teto do plano pode ter
    // cortado a parte variável, e um número recalculado divergiria da fatura
    // que o cliente recebeu — divergência é pior que ausência.
    participacaoCents: faturas.reduce(
      (s, f) =>
        s +
        f.linhas
          .filter((l) => l.kind === "participacao")
          .reduce((x, l) => x + l.totalCents, 0),
      0,
    ),
  };

  return { faturas, resumo };
}

/** Ciclos com fatura, mais recente primeiro — alimenta o filtro da tela. */
export async function ciclosComFatura(limite = 12): Promise<string[]> {
  const grupos = await prismaAdmin.invoice.groupBy({
    by: ["cycleKey"],
    where: { cycleKey: { not: null } },
    orderBy: { cycleKey: "desc" },
    take: limite,
  });
  return grupos.map((g) => g.cycleKey!).filter(Boolean);
}
