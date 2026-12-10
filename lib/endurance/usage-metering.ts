/**
 * Medição de uso — o número que o motor de preço cobra em cima.
 *
 * `billing-engine.ts` recebe `vendasElegiveisCents` e não pergunta de onde veio.
 * Este módulo é a resposta, e é o lugar onde "elegível" tem de ser uma decisão
 * explícita, porque é ela que define a fatura de quem está no plano híbrido.
 *
 * ── O que entra
 *
 * `Sale.total`, que é `subtotal − desconto` (o troco é campo separado e não
 * compõe o total). É o que o cliente efetivamente pagou.
 *
 * Hoje o PDV é a ÚNICA fonte de venda registrada no banco. Os módulos que
 * faturariam por outro caminho — comandas, agenda, mensalidades — estão todos
 * `em_desenvolvimento` desde a Fase 0 e não gravam receita. Quando qualquer um
 * deles entrar, a medição tem de ser estendida AQUI, ou o plano híbrido passa a
 * cobrar menos do que devia sem ninguém perceber.
 *
 * ── O que sai
 *
 * Nota fiscal CANCELADA, pelo `valorTotal` dela. É a única prova no nível do
 * dinheiro de que uma venda foi desfeita: `Sale` não tem status, não é apagada
 * e não guarda estorno. Devolução lançada apenas como movimentação de estoque
 * (`devolucao_cliente`) devolve a mercadoria à prateleira e não registra valor
 * nenhum, então é invisível para a medição — limitação conhecida, descrita em
 * `vendasElegiveis().limitacoes`.
 *
 * ── Quando sai
 *
 * O cancelamento é reconhecido no ciclo em que ACONTECEU (`dataCancel`), não no
 * ciclo da venda. Reconhecer na data da venda mudaria o valor de um ciclo já
 * faturado, que é exatamente o que o escopo proíbe: fatura fechada não se
 * reabre. Em troca, um cancelamento maior que as vendas do mês deixa a base
 * negativa — ver `liquidoCents`.
 */

import { prisma } from "@/lib/db";
import { reaisParaCents } from "./billing-engine";
import type { Prisma } from "@prisma/client";

/** Decimal do Postgres para centavos, sem passar por float. */
export function decimalParaCents(d: Prisma.Decimal | null): number {
  if (d == null) return 0;
  // `toFixed(2)` dá a representação decimal exata do NUMERIC(12,2); a conversão
  // para inteiro acontece uma única vez, em `reaisParaCents`.
  return reaisParaCents(d.toFixed(2));
}

export interface VendasElegiveis {
  inicio: Date;
  /** Exclusivo: `createdAt < fim`. */
  fim: Date;
  /** Soma das vendas do período, em centavos. */
  brutoCents: number;
  /** Soma das notas canceladas NO período, em centavos. Sempre ≥ 0. */
  canceladoCents: number;
  /**
   * `bruto − cancelado`. **Pode ser negativo**, quando se cancela no mês uma
   * venda de mês anterior. É devolvido com o sinal para que o crédito não
   * desapareça da vista: `aplicarBps` já não cobra percentual de base negativa,
   * mas o excedente a favor do cliente HOJE NÃO É TRANSPORTADO para o ciclo
   * seguinte. Transportar exige guardar saldo entre ciclos — trabalho do
   * fechamento de ciclo, não da medição.
   */
  liquidoCents: number;
  vendas: number;
  cancelamentos: number;
  /** O que esta medição comprovadamente não vê. Texto para o relatório. */
  limitacoes: string[];
}

/**
 * As ressalvas da base, exportadas porque deixaram de ser detalhe interno.
 *
 * Eram privadas, e o resultado era que atravessavam a prévia do ciclo inteira
 * sem nunca chegar à tela: o sistema sabia o que a conta deixa de fora e
 * guardava a informação para si. Num plano que cobra 0,5% do faturamento,
 * "qual faturamento, e o que não entrou no desconto" é a primeira pergunta do
 * cliente — e a direção do erro é a pior possível, porque o que não é
 * descontado o faz pagar MAIS.
 *
 * Agora o texto é parte do produto: aparece no cartão de prévia da assinatura e
 * é verificado em `tests/unit/metering-limitacoes.test.ts`. Mudar a redação
 * aqui muda o que o cliente lê, então mude com isso em mente.
 */
export const LIMITACAO_DEVOLUCAO =
  "Devolução lançada só como movimentação de estoque não tem valor registrado e não é descontada.";
/**
 * Até 09/12 havia uma segunda ressalva — "venda desfeita sem nota fiscal não
 * deixa registro e não é descontada". Deixou de ser verdade: o cancelamento de
 * venda (D64) registra a data e entra no desconto, com ou sem nota.
 */

/** Todas as ressalvas, na ordem em que a medição as devolve. */
export const LIMITACOES_DA_BASE = [LIMITACAO_DEVOLUCAO] as const;

/**
 * Vendas elegíveis de um período.
 *
 * Soma no banco, converte uma vez. Somar em JavaScript exigiria trazer todas as
 * vendas do mês para a memória e arredondar a cada parcela.
 */
export async function vendasElegiveis(
  orgId: string,
  inicio: Date,
  fim: Date,
): Promise<VendasElegiveis> {
  // O BRUTO inclui as vendas canceladas depois (`canceledAt: undefined`
  // desliga o filtro da extensão): a venda aconteceu no ciclo dela, e o
  // desconto entra no ciclo do CANCELAMENTO — o mesmo modelo da nota (D6).
  const [vendas, cancelados, vendasCanceladasSemNota] = await Promise.all([
    prisma.sale.aggregate({
      where: {
        organizationId: orgId,
        createdAt: { gte: inicio, lt: fim },
        canceledAt: undefined,
      },
      _sum: { total: true },
      _count: true,
    }),
    prisma.fiscalDocument.aggregate({
      where: {
        organizationId: orgId,
        status: "cancelada",
        dataCancel: { gte: inicio, lt: fim },
      },
      _sum: { valorTotal: true },
      _count: true,
    }),
    // Venda cancelada SEM nota: o desconto vem da própria venda. Com nota, já
    // entrou acima pela nota cancelada — somar as duas descontaria em dobro.
    prisma.sale.aggregate({
      where: {
        organizationId: orgId,
        canceledAt: { gte: inicio, lt: fim },
        fiscalDoc: { is: null },
      },
      _sum: { total: true },
      _count: true,
    }),
  ]);

  const brutoCents = decimalParaCents(vendas._sum.total);
  const canceladoCents =
    decimalParaCents(cancelados._sum.valorTotal) +
    decimalParaCents(vendasCanceladasSemNota._sum.total);

  return {
    inicio,
    fim,
    brutoCents,
    canceladoCents,
    liquidoCents: brutoCents - canceladoCents,
    vendas: vendas._count,
    cancelamentos: cancelados._count + vendasCanceladasSemNota._count,
    limitacoes: [...LIMITACOES_DA_BASE],
  };
}

/**
 * Vendas elegíveis do ciclo corrente da assinatura.
 *
 * A janela é a da assinatura (`currentPeriodStart`/`End`), não o mês do
 * calendário: quem assinou dia 20 é cobrado de 20 a 20, e medir por mês civil
 * cobraria percentual sobre vendas de um ciclo que ainda não terminou.
 */
export async function vendasElegiveisDoCiclo(
  orgId: string,
): Promise<VendasElegiveis | null> {
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: { currentPeriodStart: true, currentPeriodEnd: true },
  });
  if (!sub) return null;
  return vendasElegiveis(orgId, sub.currentPeriodStart, sub.currentPeriodEnd);
}

/**
 * Base para o motor de preço: o líquido, nunca negativo.
 *
 * Existe separado de `liquidoCents` para que a perda do crédito seja uma
 * decisão visível numa função, e não um `Math.max` escondido no meio de um
 * cálculo de fatura.
 */
export function baseParaCobranca(m: VendasElegiveis): number {
  return Math.max(0, m.liquidoCents);
}
