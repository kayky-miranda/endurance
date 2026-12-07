import "server-only";

/**
 * Prévia do ciclo corrente — o que a próxima fatura vai dizer, antes de dizer.
 *
 * Existe pela mesma razão do medidor de cota: cobrança que aparece só no boleto
 * vira contestação. No plano híbrido isso é mais agudo, porque o valor varia
 * com o faturamento do cliente — ele precisa poder conferir a base, não só
 * aceitar o total.
 *
 * É uma PROJEÇÃO, e diz isso: o ciclo não terminou, as vendas de hoje ainda
 * entram, e um cancelamento pode baixar a base. Chamar de "valor da fatura"
 * seria prometer um número que vai mudar.
 */

import { prisma } from "@/lib/db";
import { condicoesDaAssinatura } from "./plan-store";
import { vendasElegiveis, baseParaCobranca } from "./usage-metering";
import { montarLinhas, type LinhaFatura } from "./cycle-close";
import type { Franquia, ItemAvulso } from "./billing-engine";

export interface PreviaDoCiclo {
  planId: string;
  /** Nulo quando o plano vem do catálogo TypeScript. */
  versao: number | null;
  inicio: string;
  fim: string;
  /** Linhas projetadas, no mesmo formato da fatura real. */
  linhas: LinhaFatura[];
  totalCents: number;
  /** Base do percentual já líquida de cancelamentos. */
  vendasElegiveisCents: number;
  vendas: number;
  canceladoCents: number;
  /** Saldo de crédito disponível, em centavos. */
  creditoDisponivelCents: number;
  creditoAplicadoCents: number;
  /** `true` quando o plano cobra percentual sobre o faturamento. */
  temPercentual: boolean;
  /** O que a projeção não vê. Vem da medição. */
  limitacoes: string[];
}

/**
 * Projeta a fatura do ciclo em andamento.
 *
 * Usa `montarLinhas` do fechamento, de propósito: se a prévia tivesse cálculo
 * próprio, ela e a fatura divergiriam na primeira mudança de regra — e a
 * divergência apareceria como "o sistema me mostrou um valor e cobrou outro",
 * que é pior que não ter prévia nenhuma.
 */
export async function previaDoCiclo(
  orgId: string,
): Promise<PreviaDoCiclo | null> {
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: {
      plan: true,
      planVersionId: true,
      status: true,
      currentPeriodStart: true,
      currentPeriodEnd: true,
      fiscalDocsUsed: true,
      creditoCents: true,
    },
  });
  if (!sub) return null;

  const termos = await condicoesDaAssinatura(sub);
  if (!termos) return null;

  const medicao = await vendasElegiveis(
    orgId,
    sub.currentPeriodStart,
    sub.currentPeriodEnd,
  );
  const base = baseParaCobranca(medicao);

  const franquias: Franquia[] = [
    {
      recurso: "Documentos fiscais",
      incluido: termos.entitlements.fiscalDocs,
      consumido: sub.fiscalDocsUsed,
      precoUnitarioCents: termos.entitlements.fiscalOverageCents,
    },
  ];

  const adicionais: ItemAvulso[] = [];
  const precoAssento = termos.entitlements.extraSeatCents;
  if (precoAssento && termos.entitlements.seats > 0) {
    const usuarios = await prisma.user.count({
      where: {
        organizationId: orgId,
        status: { notIn: ["blocked", "deleted"] },
      },
    });
    const extras = Math.max(0, usuarios - termos.entitlements.seats);
    if (extras > 0)
      adicionais.push({
        descricao: `${extras} usuário(s) além do plano`,
        totalCents: extras * precoAssento,
      });
  }

  // Mesma mecânica do fechamento: calcula sem crédito para saber quanto cabe.
  const semCredito = montarLinhas({
    termos,
    vendasElegiveisCents: base,
    franquias,
    adicionais,
    creditoAplicadoCents: 0,
  });
  const creditoAplicado = Math.min(sub.creditoCents, semCredito.totalCents);

  const { linhas, totalCents } = montarLinhas({
    termos,
    vendasElegiveisCents: base,
    franquias,
    adicionais,
    creditoAplicadoCents: creditoAplicado,
  });

  return {
    planId: termos.planId,
    versao: termos.versao,
    inicio: sub.currentPeriodStart.toISOString(),
    fim: sub.currentPeriodEnd.toISOString(),
    linhas,
    totalCents,
    vendasElegiveisCents: base,
    vendas: medicao.vendas,
    canceladoCents: medicao.canceladoCents,
    creditoDisponivelCents: sub.creditoCents,
    creditoAplicadoCents: creditoAplicado,
    temPercentual: termos.condicoes.percentualBps > 0,
    limitacoes: medicao.limitacoes,
  };
}
