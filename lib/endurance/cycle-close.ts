/**
 * Fechamento de ciclo — onde a medição vira fatura.
 *
 * É o ponto do sistema com o maior custo por erro: roda sozinho, cobra de todo
 * mundo ao mesmo tempo e o cliente só descobre depois. As três coisas que não
 * podem falhar, em ordem:
 *
 *  1. **Não cobrar duas vezes.** A garantia é do banco, não do código: índice
 *     único em (organizationId, cycleKey). O código tenta e trata a recusa.
 *  2. **A soma das linhas é o total.** Fatura cujo total não se explica pelas
 *     linhas é fatura que o suporte não consegue defender.
 *  3. **Não perder crédito do cliente.** Crédito não aplicado permanece como
 *     saldo; não desaparece por arredondamento nem por ciclo pulado.
 *
 * O que este módulo NÃO faz: cobrar. Ele emite a fatura com status `pendente`.
 * Quem fala com o gateway é o serviço de cobrança, e separar as duas coisas é o
 * que permite fechar ciclo em ambiente sem credencial de pagamento.
 */

import { prisma, prismaAdmin, orgTx } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { proximoNumeroDeFatura } from "./invoice-number";
import {
  aplicarBps,
  montarFatura,
  type Franquia,
  type ItemAvulso,
} from "./billing-engine";
import { condicoesDaAssinatura, type TermosComerciais } from "./plan-store";
import { vendasElegiveis, baseParaCobranca } from "./usage-metering";
import { nextPeriodEnd } from "./billing";
import { valorAvulsoCents } from "./invoice-charge-ref";

/** Status de assinatura que geram fatura de ciclo. */
const COBRAVEIS = new Set(["active", "past_due"]);

export interface LinhaFatura {
  /**
   * `participacao` é a parte variável do plano híbrido, separada de
   * `assinatura` de propósito: enquanto B9 estiver aberto ela é faturada e
   * NÃO é cobrada pelo gateway, e uma receita que não entra precisa ser
   * somável sem adivinhar pela descrição.
   */
  kind:
    | "assinatura"
    | "participacao"
    | "excedente"
    | "adicional"
    | "ajuste"
    | "desconto";
  descricao: string;
  quantidade: number;
  unitarioCents: number;
  totalCents: number;
  ordem: number;
}

export interface FaturaFechada {
  id: string;
  number: string;
  cycleKey: string;
  totalCents: number;
  periodStart: Date;
  periodEnd: Date;
  linhas: LinhaFatura[];
  creditoAplicadoCents: number;
  creditoGeradoCents: number;
}

export type ResultadoFechamento =
  | { ok: true; fatura: FaturaFechada; jaExistia: boolean }
  | { ok: false; motivo: string };

/** Chave do ciclo: a data de início, em AAAA-MM-DD, em UTC. */
export function chaveDoCiclo(inicio: Date): string {
  return inicio.toISOString().slice(0, 10);
}

/**
 * Monta as linhas a partir da fatura calculada.
 *
 * Separado do acesso ao banco de propósito: é a parte que precisa ser testada
 * sem Postgres, e é onde a regra "soma das linhas = total" vive.
 */
export function montarLinhas(params: {
  termos: TermosComerciais;
  vendasElegiveisCents: number;
  franquias: Franquia[];
  adicionais: ItemAvulso[];
  creditoAplicadoCents: number;
}): { linhas: LinhaFatura[]; totalCents: number } {
  const { termos } = params;
  const f = montarFatura({
    condicoes: termos.condicoes,
    vendasElegiveisCents: params.vendasElegiveisCents,
    franquias: params.franquias,
    adicionais: params.adicionais,
    descontos: params.creditoAplicadoCents
      ? [
          {
            descricao: "Crédito de ciclo anterior",
            totalCents: params.creditoAplicadoCents,
          },
        ]
      : [],
  });

  const linhas: LinhaFatura[] = [];
  let ordem = 0;

  // A assinatura sai como UMA linha quando é só mensalidade, e como duas
  // quando tem percentual — o cliente do plano híbrido precisa ver a conta do
  // percentual, senão a fatura parece arbitrária.
  if (f.assinatura.fixoCents > 0) {
    linhas.push({
      kind: "assinatura",
      descricao: `Assinatura ${termos.planName}`,
      quantidade: 1,
      unitarioCents: f.assinatura.fixoCents,
      totalCents: f.assinatura.fixoCents,
      ordem: ordem++,
    });
  }
  if (f.assinatura.variavelCents > 0) {
    const pct = (termos.condicoes.percentualBps / 100).toLocaleString("pt-BR");
    linhas.push({
      kind: "participacao",
      descricao: `Participação no faturamento (${pct}% de ${(
        params.vendasElegiveisCents / 100
      ).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })})`,
      quantidade: 1,
      unitarioCents: f.assinatura.variavelCents,
      totalCents: f.assinatura.variavelCents,
      ordem: ordem++,
    });
  }
  // O teto entra como linha NEGATIVA em vez de sumir dentro do valor da
  // assinatura. É a diferença entre o cliente ver "o teto te poupou R$ 50" e
  // ver um número que não fecha com a tabela de preços.
  if (f.assinatura.tetoAplicado) {
    const abatido = f.assinatura.totalCents - f.assinatura.subtotalCents;
    linhas.push({
      kind: "ajuste",
      descricao: "Teto do plano aplicado",
      quantidade: 1,
      unitarioCents: abatido,
      totalCents: abatido,
      ordem: ordem++,
    });
  }

  for (const e of f.excedentes) {
    linhas.push({
      kind: "excedente",
      descricao: `${e.recurso} além da franquia`,
      quantidade: e.quantidade,
      unitarioCents: e.precoUnitarioCents,
      totalCents: e.totalCents,
      ordem: ordem++,
    });
  }
  for (const a of f.adicionais) {
    linhas.push({
      kind: "adicional",
      descricao: a.descricao,
      quantidade: 1,
      unitarioCents: a.totalCents,
      totalCents: a.totalCents,
      ordem: ordem++,
    });
  }
  for (const d of f.descontos) {
    linhas.push({
      kind: "desconto",
      descricao: d.descricao,
      quantidade: 1,
      unitarioCents: -d.totalCents,
      totalCents: -d.totalCents,
      ordem: ordem++,
    });
  }

  return { linhas, totalCents: f.totalCents };
}

/** Soma das linhas. Existe para o teste poder afirmar que fecha com o total. */
export function somaDasLinhas(linhas: LinhaFatura[]): number {
  return linhas.reduce((t, l) => t + l.totalCents, 0);
}


/**
 * Fecha o ciclo corrente de uma organização.
 *
 * Idempotente: chamar duas vezes no mesmo ciclo devolve a mesma fatura, com
 * `jaExistia: true`. Não é "best effort" — é o requisito, porque este caminho
 * vai rodar num cron que pode ser disparado duas vezes.
 */
export async function fecharCiclo(
  orgId: string,
  opts: { em?: Date; forcar?: string } = {},
): Promise<ResultadoFechamento> {
  const em = opts.em ?? new Date();

  const sub = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
  });
  if (!sub) return { ok: false, motivo: "Organização sem assinatura." };
  if (!COBRAVEIS.has(sub.status))
    return {
      ok: false,
      motivo: `Assinatura em "${sub.status}" não gera fatura de ciclo.`,
    };
  const cycleKey = chaveDoCiclo(sub.currentPeriodStart);

  // `forcar` tem de NOMEAR o ciclo que pretende fechar.
  //
  // Enquanto era um booleano, duas chamadas forçadas seguidas cobravam DOIS
  // ciclos: a primeira fecha e gira o período, e a segunda encontra um ciclo
  // novo e fecha esse também. No caminho do cron isso não acontece, porque
  // depois do giro o período corrente termina no futuro e a guarda de tempo
  // barra — mas quem apertasse "forçar fechamento" duas vezes no suporte
  // faturava o cliente duas vezes. Medido contra o banco de staging.
  //
  // Exigir a chave transforma a repetição em recusa: na segunda chamada o
  // ciclo corrente já é outro e a chave não corresponde mais.
  if (opts.forcar && opts.forcar !== cycleKey)
    return {
      ok: false,
      motivo: `O ciclo corrente é ${cycleKey}, não ${opts.forcar}. Nada foi fechado.`,
    };
  if (em < sub.currentPeriodEnd && !opts.forcar)
    return { ok: false, motivo: "Ciclo ainda em andamento." };

  // Idempotência, primeiro passo: se já fechou, devolve o que existe.
  const existente = await prisma.invoice.findFirst({
    where: { organizationId: orgId, cycleKey },
    include: { lines: { orderBy: { ordem: "asc" } } },
  });
  if (existente) {
    return {
      ok: true,
      jaExistia: true,
      fatura: {
        id: existente.id,
        number: existente.number,
        cycleKey,
        totalCents: existente.totalCents,
        periodStart: existente.periodStart,
        periodEnd: existente.periodEnd,
        creditoAplicadoCents: existente.creditoAplicadoCents,
        creditoGeradoCents: existente.creditoGeradoCents,
        linhas: existente.lines.map((l) => ({
          kind: l.kind as LinhaFatura["kind"],
          descricao: l.descricao,
          quantidade: l.quantidade,
          unitarioCents: l.unitarioCents,
          totalCents: l.totalCents,
          ordem: l.ordem,
        })),
      },
    };
  }

  const termos = await condicoesDaAssinatura(sub);
  if (!termos)
    return {
      ok: false,
      motivo: `Plano "${sub.plan}" não encontrado no catálogo nem no banco.`,
    };

  const medicao = await vendasElegiveis(
    orgId,
    sub.currentPeriodStart,
    sub.currentPeriodEnd,
  );
  const base = baseParaCobranca(medicao);

  // Franquia fiscal. O contador vem da assinatura, onde a emissão o incrementa
  // de forma atômica (ver fiscal-quota.ts).
  const franquias: Franquia[] = [
    {
      recurso: "Documentos fiscais",
      incluido: termos.entitlements.fiscalDocs,
      consumido: sub.fiscalDocsUsed,
      precoUnitarioCents: termos.entitlements.fiscalOverageCents,
    },
  ];

  // Usuário adicional. Só cobra se o plano vende avulso; do contrário o limite
  // é limite e quem precisa de mais sobe de plano.
  const adicionais: ItemAvulso[] = [];
  const precoAssento = termos.entitlements.extraSeatCents;
  if (precoAssento && termos.entitlements.seats > 0) {
    const usuarios = await prisma.user.count({
      // Mesmo critério de `plan-limits.ts`: usuário bloqueado ou removido não
      // ocupa assento, então também não é cobrado.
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

  // Crédito: calcula a fatura sem ele para saber quanto cabe aplicar. Aplicar
  // mais do que a fatura jogaria o resto no lixo — o excedente tem de continuar
  // sendo saldo.
  const semCredito = montarLinhas({
    termos,
    vendasElegiveisCents: base,
    franquias,
    adicionais,
    creditoAplicadoCents: 0,
  });
  // Com gateway, a mensalidade fixa é cobrada pela ASSINATURA RECORRENTE, que
  // carrega um valor fixo e não aceita abatimento por ciclo. Aplicar crédito
  // contra ela produziria uma fatura dizendo R$ 0,00 enquanto o gateway cobra
  // a mensalidade cheia — o cliente pagaria o que a fatura diz que ele não
  // deve. O crédito abate só a parte avulsa; o resto continua como saldo
  // (invariante 3: crédito não se perde, só espera). Sem gateway, a fatura é
  // a única verdade e o crédito abate tudo, como sempre. Ver D51.
  const abatível = sub.asaasSubscriptionId
    ? valorAvulsoCents(semCredito.totalCents, semCredito.linhas)
    : semCredito.totalCents;
  const creditoAplicado = Math.min(sub.creditoCents, abatível);

  const { linhas, totalCents } = montarLinhas({
    termos,
    vendasElegiveisCents: base,
    franquias,
    adicionais,
    creditoAplicadoCents: creditoAplicado,
  });

  // Crédito GERADO: cancelamento que superou as vendas do ciclo significa que o
  // cliente pagou percentual, num ciclo anterior, sobre venda que foi desfeita.
  // O crédito é o percentual daquele excesso — não o excesso inteiro, que é
  // faturamento dele, não nosso.
  const excesso = Math.max(0, -medicao.liquidoCents);
  const creditoGerado =
    termos.condicoes.estrategia === "HYBRID"
      ? aplicarBps(excesso, termos.condicoes.percentualBps)
      : 0;

  const novoInicio = sub.currentPeriodEnd;
  const novoFim = nextPeriodEnd(novoInicio);
  const saldoFinal = sub.creditoCents - creditoAplicado + creditoGerado;

  // Uma transação: a fatura, as linhas, o giro do período e a zeragem dos
  // contadores são um único fato. Gravar a fatura e falhar no giro faria o
  // próximo fechamento cobrar o mesmo ciclo de novo com os contadores já
  // usados.
  for (let tentativa = 0; ; tentativa++) {
    try {
      // `orgTx`, não `prisma.$transaction`: sob RLS a transação comum perde o
      // escopo operação a operação, e o rollback deixa de valer para elas
      // (medido em db.ts). Fatura e giro do período têm de cair juntos.
      const fatura = await orgTx(orgId, async (tx) => {
        const inv = await tx.invoice.create({
          data: {
            organizationId: orgId,
            subscriptionId: sub.id,
            number: await proximoNumeroDeFatura(orgId, em, tentativa),
            cycleKey,
            plan: termos.planId,
            planVersionId: termos.planVersionId,
            amount: (totalCents / 100).toFixed(2),
            totalCents,
            status: "pendente",
            periodStart: sub.currentPeriodStart,
            periodEnd: sub.currentPeriodEnd,
            issuedAt: em,
            paidAt: null,
            vendasElegiveisCents: base,
            creditoAplicadoCents: creditoAplicado,
            creditoGeradoCents: creditoGerado,
            lines: { create: linhas },
          },
        });

        await tx.subscription.update({
          where: { id: sub.id },
          data: {
            currentPeriodStart: novoInicio,
            currentPeriodEnd: novoFim,
            creditoCents: saldoFinal,
            // Franquias são POR CICLO: o contador zera aqui, no fechamento, em
            // vez de esperar o vencimento preguiçoso da janela. Com a fatura
            // emitida, o ciclo acabou — e deixar o contador andando faria o
            // documento do ciclo novo ser cobrado no excedente do velho.
            fiscalDocsUsed: 0,
            fiscalDocsSince: novoInicio,
            aiCreditsUsed: 0,
            aiCreditsSince: novoInicio,
          },
        });

        return inv;
      });

      return {
        ok: true,
        jaExistia: false,
        fatura: {
          id: fatura.id,
          number: fatura.number,
          cycleKey,
          totalCents,
          periodStart: sub.currentPeriodStart,
          periodEnd: sub.currentPeriodEnd,
          linhas,
          creditoAplicadoCents: creditoAplicado,
          creditoGeradoCents: creditoGerado,
        },
      };
    } catch (e) {
      const código = (e as { code?: string }).code;
      // P2002 no número da fatura: duas emissões pediram o mesmo sequencial.
      // Conta de novo e tenta o seguinte — mesmo idioma de billing-service.
      if (código === "P2002" && tentativa < 4) {
        const alvo = String((e as { meta?: { target?: unknown } }).meta?.target);
        // Mas se a colisão foi no cycleKey, OUTRO processo já fechou este ciclo.
        // Repetir não resolve: devolve a fatura dele.
        if (alvo.includes("cycleKey")) {
          const dele = await prisma.invoice.findFirst({
            where: { organizationId: orgId, cycleKey },
            include: { lines: { orderBy: { ordem: "asc" } } },
          });
          if (dele)
            return {
              ok: true,
              jaExistia: true,
              fatura: {
                id: dele.id,
                number: dele.number,
                cycleKey,
                totalCents: dele.totalCents,
                periodStart: dele.periodStart,
                periodEnd: dele.periodEnd,
                creditoAplicadoCents: dele.creditoAplicadoCents,
                creditoGeradoCents: dele.creditoGeradoCents,
                linhas: dele.lines.map((l) => ({
                  kind: l.kind as LinhaFatura["kind"],
                  descricao: l.descricao,
                  quantidade: l.quantidade,
                  unitarioCents: l.unitarioCents,
                  totalCents: l.totalCents,
                  ordem: l.ordem,
                })),
              },
            };
        }
        continue;
      }
      throw e;
    }
  }
}

/**
 * Fecha todos os ciclos vencidos. É o que o cron chama.
 *
 * Uma organização que falha não derruba as outras: o erro é coletado e o laço
 * continua. Um banco de dados com mil clientes não pode ter a cobrança de
 * todos travada por um registro ruim.
 */
export async function fecharCiclosVencidos(
  em: Date = new Date(),
): Promise<{
  fechadas: number;
  jaFechadas: number;
  ignoradas: number;
  erros: { orgId: string; erro: string }[];
}> {
  // Atravessa todas as empresas — só o papel dono enxerga. Com o papel
  // restrito (DB_RLS=on) e sem escopo, esta consulta devolvia ZERO linhas, e
  // o cron fechava nenhum ciclo sem erro nenhum. Cada fechamento roda depois
  // dentro do escopo da sua empresa.
  const vencidas = await prismaAdmin.subscription.findMany({
    where: { status: { in: [...COBRAVEIS] }, currentPeriodEnd: { lte: em } },
    select: { organizationId: true },
  });

  let fechadas = 0;
  let jaFechadas = 0;
  let ignoradas = 0;
  const erros: { orgId: string; erro: string }[] = [];

  for (const { organizationId } of vencidas) {
    try {
      const r = await comEscopo(organizationId, () =>
        fecharCiclo(organizationId, { em }),
      );
      if (!r.ok) ignoradas++;
      else if (r.jaExistia) jaFechadas++;
      else fechadas++;
    } catch (e) {
      erros.push({ orgId: organizationId, erro: (e as Error).message });
    }
  }

  return { fechadas, jaFechadas, ignoradas, erros };
}
