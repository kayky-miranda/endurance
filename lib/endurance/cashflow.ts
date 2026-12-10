import "server-only";
import { dataHoraEmBrasilia, inicioDoDiaReal } from "./scheduling";
import { prisma } from "@/lib/db";
import { money } from "./money";
import { T } from "./sql";

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface CashflowDay {
  label: string; // dd/mm
  entradas: number;
  saidas: number;
}

export interface DRE {
  receita: number; // receita bruta de vendas
  cmv: number; // custo das mercadorias vendidas
  lucroBruto: number;
  margemBruta: number; // %
  despesas: number; // contas a pagar (operacionais)
  resultado: number; // resultado líquido
}

export interface CashflowReport {
  series: CashflowDay[];
  totalEntradas: number;
  totalSaidas: number;
  saldo: number;
  dre: DRE;
  hasData: boolean;
}

/**
 * Fluxo de caixa (entradas x saídas realizadas, por dia) + DRE simplificado,
 * unindo as vendas (receita/CMV) e o financeiro (recebido/pago e despesas).
 */
const DIA_MS = 86_400_000;

export async function getCashflow(
  org: string,
  days = 30,
  chartDays = 14,
): Promise<CashflowReport> {
  const now = new Date();
  // Dias de Brasília como instantes reais (T5): paidAt é carimbo do banco, e
  // o servidor de produção roda em UTC.
  const hoje = inicioDoDiaReal();
  const start = new Date(hoje.getTime() - (days - 1) * DIA_MS);

  // Tudo numa onda só, e as somas da DRE feitas NO BANCO. Antes: quatro
  // consultas em fila, e todas as vendas do período com todos os itens (mais o
  // catálogo inteiro) trazidos para a memória só para somar receita e CMV.
  const [paid, receitaAgg, cmvRows, despesasAgg] = await Promise.all([
    // --- Fluxo de caixa realizado (por paidAt) ---
    prisma.financialEntry.findMany({
      where: { organizationId: org, status: "pago", paidAt: { gte: start } },
      select: { kind: true, amount: true, paidAt: true },
    }),
    // --- DRE (competência) ---
    prisma.sale.aggregate({
      where: { organizationId: org, createdAt: { gte: start } },
      _sum: { total: true },
      _count: true,
    }),
    // CMV = Σ quantidade × custo ATUAL do produto. Produto apagado entra com
    // custo zero — a mesma regra da versão anterior, que só enxergava os
    // produtos não apagados.
    prisma.$queryRaw<{ cmv: number | null }[]>`
      SELECT SUM(i."quantity" * p."cost")::float8 AS cmv
      FROM ${T("SaleItem")} i
      JOIN ${T("Sale")} s ON s."id" = i."saleId"
      JOIN ${T("Product")} p ON p."id" = i."productId" AND p."deletedAt" IS NULL
      WHERE s."organizationId" = ${org} AND s."createdAt" >= ${start}
        AND s."canceledAt" IS NULL`,
    // Despesas operacionais: contas a pagar com vencimento no período.
    prisma.financialEntry.aggregate({
      where: {
        organizationId: org,
        kind: "pagar",
        dueDate: { gte: start, lte: now },
      },
      _sum: { amount: true },
    }),
  ]);

  const chartStart = new Date(hoje.getTime() - (chartDays - 1) * DIA_MS);

  const byDay = new Map<string, { entradas: number; saidas: number }>();
  const series: CashflowDay[] = [];
  for (let i = 0; i < chartDays; i++) {
    // Chave = data de Brasília; o pagamento cai no dia em que aconteceu aqui.
    const key = dataHoraEmBrasilia(
      new Date(chartStart.getTime() + i * DIA_MS),
    ).data;
    const entry = { entradas: 0, saidas: 0 };
    byDay.set(key, entry);
    series.push({
      label: `${key.slice(8, 10)}/${key.slice(5, 7)}`,
      entradas: 0,
      saidas: 0,
    });
  }

  let totalEntradas = 0;
  let totalSaidas = 0;
  for (const e of paid) {
    if (!e.paidAt) continue;
    const amount = money(e.amount);
    if (e.kind === "receber") totalEntradas += amount;
    else totalSaidas += amount;
    const key = dataHoraEmBrasilia(e.paidAt).data;
    const slot = byDay.get(key);
    if (slot) {
      if (e.kind === "receber") slot.entradas += amount;
      else slot.saidas += amount;
    }
  }
  // Aplica os acumulados diários à série ordenada.
  for (let i = 0; i < series.length; i++) {
    const key = dataHoraEmBrasilia(
      new Date(chartStart.getTime() + i * DIA_MS),
    ).data;
    const slot = byDay.get(key)!;
    series[i].entradas = round2(slot.entradas);
    series[i].saidas = round2(slot.saidas);
  }

  const receita = round2(money(receitaAgg._sum.total ?? 0));
  const cmv = round2(cmvRows[0]?.cmv ?? 0);
  const lucroBruto = round2(receita - cmv);
  const margemBruta = receita > 0 ? round2((lucroBruto / receita) * 100) : 0;

  const despesas = round2(money(despesasAgg._sum.amount ?? 0));
  const resultado = round2(lucroBruto - despesas);

  return {
    series,
    totalEntradas: round2(totalEntradas),
    totalSaidas: round2(totalSaidas),
    saldo: round2(totalEntradas - totalSaidas),
    dre: { receita, cmv, lucroBruto, margemBruta, despesas, resultado },
    hasData: paid.length > 0 || receitaAgg._count > 0,
  };
}
