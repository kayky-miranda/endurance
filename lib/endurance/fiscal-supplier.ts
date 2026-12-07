/**
 * Pool global do fornecedor fiscal — a nossa conta, não a do cliente.
 *
 * As duas franquias não se falam, e confundi-las é o erro que torna a operação
 * fiscal deficitária sem ninguém perceber:
 *
 *   Franquia do PLANO       individual, por cliente, estourar gera receita
 *   Franquia do FORNECEDOR  compartilhada por todos, estourar gera CUSTO
 *
 * É perfeitamente possível pagar excedente ao fornecedor num ciclo em que
 * nenhum cliente estourou a franquia dele — basta muitos clientes consumirem
 * pouco. O inverso também: um cliente estoura, gera receita de excedente, e o
 * pool global ainda tem saldo.
 *
 * Este módulo mede o pool e o custo. Ele NÃO cobra nada de ninguém.
 *
 * Lê com `prismaAdmin` porque `FiscalSupplierContract` é tabela de
 * plataforma, negada ao papel restrito do app: o custo por documento é o
 * piso da nossa margem, e um cliente que o lesse saberia exatamente quanto
 * sobra para nós em cada nota dele. Quem consulta isto — painel de
 * plataforma e conferências — já atravessa empresas por natureza.
 */

import { prismaAdmin as prisma } from "@/lib/db";
import { custoFornecedorFiscal } from "./billing-engine";

/** Fração de centavo cabe aqui: 12500 milésimos = 12,5 centavos = R$ 0,125. */
export const MILLICENTS_POR_CENTAVO = 1000;

export function millicentsParaCents(m: number): number {
  return m / MILLICENTS_POR_CENTAVO;
}

export interface ContratoFornecedor {
  id: string;
  provider: string;
  plano: string;
  mensalidadeCents: number;
  franquiaDocumentos: number;
  custoExcedenteMillicents: number;
  /** `false` = referência da tabela pública, não contrato assinado. */
  contratado: boolean;
  vigenteDe: Date;
  vigenteAte: Date | null;
  notes: string;
}

/**
 * Contrato vigente de um fornecedor.
 *
 * Havendo mais de um vigente (erro de cadastro), vale o de início mais
 * recente — e um contrato ASSINADO ganha de uma linha de referência, porque
 * conciliar fatura com preço de tabela dá divergência garantida.
 */
export async function contratoVigente(
  provider = "focusnfe",
  em: Date = new Date(),
): Promise<ContratoFornecedor | null> {
  const linhas = await prisma.fiscalSupplierContract.findMany({
    where: {
      provider,
      vigenteDe: { lte: em },
      OR: [{ vigenteAte: null }, { vigenteAte: { gt: em } }],
    },
    orderBy: [{ contratado: "desc" }, { vigenteDe: "desc" }],
    take: 1,
  });
  return linhas[0] ?? null;
}

/**
 * Documentos que CUSTAM no fornecedor, num período, somando todas as empresas.
 *
 * O critério é o mesmo de `documentoCusta`: emissão real (provider preenchido)
 * em produção (`ambiente = "1"`). Simulação e homologação não entram porque não
 * são cobradas — contá-las inflaria o custo e esconderia a margem real.
 *
 * Conta por data de EMISSÃO. Documento cancelado continua contando: o
 * fornecedor cobrou a transmissão, e o cancelamento é outra transmissão.
 */
export async function consumoGlobal(
  inicio: Date,
  fim: Date,
  provider = "focusnfe",
): Promise<{ documentos: number; porOrganizacao: number }> {
  const where = {
    provider,
    ambiente: "1",
    dataEmissao: { gte: inicio, lt: fim },
  };
  const [documentos, orgs] = await Promise.all([
    prisma.fiscalDocument.count({ where }),
    prisma.fiscalDocument.groupBy({ by: ["organizationId"], where }),
  ]);
  return { documentos, porOrganizacao: orgs.length };
}

export interface SaldoDoPool {
  contrato: ContratoFornecedor;
  inicio: Date;
  fim: Date;
  documentos: number;
  organizacoes: number;
  /** Quanto ainda cabe na franquia. Negativo = já estourou. */
  saldo: number;
  /** 0–1. Acima de 1 quando estourou. */
  consumo: number;
  excedentes: number;
  mensalidadeCents: number;
  excedenteCents: number;
  custoTotalCents: number;
  /** `true` quando passou do limiar de alerta. */
  alerta: boolean;
}

/**
 * Limiar de alerta do pool: 80%.
 *
 * Não é um número redondo escolhido por estética. O pool é compartilhado e o
 * consumo não é controlável por nós — um cliente novo com volume alto pode
 * consumir o resto da franquia em dias. Avisar a 80% deixa margem para subir de
 * plano no fornecedor antes do excedente, que é a única ação disponível.
 */
export const LIMIAR_DE_ALERTA = 0.8;

/** Estado do pool num período. */
export async function saldoDoPool(
  inicio: Date,
  fim: Date,
  provider = "focusnfe",
  em: Date = new Date(),
): Promise<SaldoDoPool | null> {
  const contrato = await contratoVigente(provider, em);
  if (!contrato) return null;

  const { documentos, porOrganizacao } = await consumoGlobal(
    inicio,
    fim,
    provider,
  );

  const custo = custoFornecedorFiscal({
    mensalidadeCents: contrato.mensalidadeCents,
    franquiaDocumentos: contrato.franquiaDocumentos,
    documentosConsumidos: documentos,
    custoExcedenteCents: millicentsParaCents(
      contrato.custoExcedenteMillicents,
    ),
  });

  const consumo =
    contrato.franquiaDocumentos > 0
      ? documentos / contrato.franquiaDocumentos
      : 0;

  return {
    contrato,
    inicio,
    fim,
    documentos,
    organizacoes: porOrganizacao,
    saldo: contrato.franquiaDocumentos - documentos,
    consumo,
    excedentes: custo.excedentes,
    mensalidadeCents: contrato.mensalidadeCents,
    excedenteCents: custo.excedenteCents,
    custoTotalCents: custo.totalCents,
    alerta: consumo >= LIMIAR_DE_ALERTA,
  };
}

export interface MargemFiscal {
  pool: SaldoDoPool;
  /** Receita de excedente fiscal faturada no período, em centavos. */
  receitaExcedenteCents: number;
  /** Quantos documentos excedentes foram cobrados dos clientes. */
  documentosExcedentesCobrados: number;
  /**
   * `receitaExcedente − custoTotal`. **Não é a margem do produto fiscal**: a
   * parte da mensalidade que paga a franquia inclusa não está alocada aqui, e
   * alocá-la exigiria um critério de rateio que ninguém decidiu. É o número
   * honesto que os dados sustentam, e por isso se chama "parcial".
   */
  resultadoParcialCents: number;
  /** O que este cálculo deliberadamente não considera. */
  limitacoes: string[];
}

/**
 * Resultado fiscal parcial do período.
 *
 * A receita sai das LINHAS de fatura, não de uma estimativa: é o que foi
 * efetivamente cobrado por documento excedente.
 */
export async function margemFiscal(
  inicio: Date,
  fim: Date,
  provider = "focusnfe",
): Promise<MargemFiscal | null> {
  const pool = await saldoDoPool(inicio, fim, provider);
  if (!pool) return null;

  const linhas = await prisma.invoiceLine.findMany({
    where: {
      kind: "excedente",
      descricao: { contains: "Documentos fiscais" },
      invoice: { periodStart: { gte: inicio }, periodEnd: { lte: fim } },
    },
    select: { totalCents: true, quantidade: true },
  });

  const receitaExcedenteCents = linhas.reduce((t, l) => t + l.totalCents, 0);
  const documentosExcedentesCobrados = linhas.reduce(
    (t, l) => t + l.quantidade,
    0,
  );

  return {
    pool,
    receitaExcedenteCents,
    documentosExcedentesCobrados,
    resultadoParcialCents: receitaExcedenteCents - pool.custoTotalCents,
    limitacoes: [
      "A parte da mensalidade que cobre a franquia inclusa não está alocada — exigiria critério de rateio.",
      "Documento cancelado conta no custo (o fornecedor cobra a transmissão) e não gera receita.",
      pool.contrato.contratado
        ? ""
        : "O contrato usado é linha de REFERÊNCIA da tabela pública, não contrato assinado.",
    ].filter(Boolean),
  };
}

/**
 * Preço mínimo do excedente para o cliente, em centavos, dado o custo.
 *
 * Existe para ser uma trava verificável em vez de uma frase num comentário: o
 * excedente cobrado tem de ficar ACIMA do custo por documento, senão emitir
 * nota dá prejuízo. A margem mínima de 2× cobre o custo e o trabalho de
 * processar — não é lucro, é não-prejuízo.
 */
export function precoMinimoExcedenteCents(
  custoExcedenteMillicents: number,
  multiplo = 2,
): number {
  return Math.ceil(millicentsParaCents(custoExcedenteMillicents) * multiplo);
}

/**
 * Confere se as versões de plano vigentes cobram excedente acima do custo.
 *
 * É uma verificação de CONFIGURAÇÃO, para rodar no painel e no verificador: um
 * reajuste no fornecedor pode tornar deficitário um preço que era saudável, e
 * nada no sistema avisaria.
 */
export async function planosComExcedenteDeficitario(
  provider = "focusnfe",
  em: Date = new Date(),
): Promise<
  {
    planId: string;
    versao: number;
    cobradoCents: number;
    minimoCents: number;
  }[]
> {
  const contrato = await contratoVigente(provider, em);
  if (!contrato) return [];
  const minimo = precoMinimoExcedenteCents(
    contrato.custoExcedenteMillicents,
  );

  const versoes = await prisma.planVersion.findMany({
    where: {
      effectiveFrom: { lte: em },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: em } }],
    },
    select: { planId: true, version: true, fiscalOverageCents: true },
  });

  return versoes
    .filter((v) => v.fiscalOverageCents < minimo)
    .map((v) => ({
      planId: v.planId,
      versao: v.version,
      cobradoCents: v.fiscalOverageCents,
      minimoCents: minimo,
    }));
}
