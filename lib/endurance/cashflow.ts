import "server-only";
import { dataHoraEmBrasilia, inicioDoDiaReal } from "./scheduling";
import { prisma } from "@/lib/db";
import { money } from "./money";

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

  // --- Fluxo de caixa realizado (por paidAt) ---
  const paid = await prisma.financialEntry.findMany({
    where: { organizationId: org, status: "pago", paidAt: { gte: start } },
    select: { kind: true, amount: true, paidAt: true },
  });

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

  // --- DRE (competência) ---
  const sales = await prisma.sale.findMany({
    where: { organizationId: org, createdAt: { gte: start } },
    select: { total: true, items: true },
  });
  const products = await prisma.product.findMany({
    where: { organizationId: org },
    select: { id: true, cost: true },
  });
  const costById = new Map(products.map((p) => [p.id, money(p.cost)]));

  let receita = 0;
  let cmv = 0;
  for (const s of sales) {
    receita += money(s.total);
    for (const it of s.items) {
      const c = it.productId ? (costById.get(it.productId) ?? 0) : 0;
      cmv += c * it.quantity;
    }
  }
  receita = round2(receita);
  cmv = round2(cmv);
  const lucroBruto = round2(receita - cmv);
  const margemBruta = receita > 0 ? round2((lucroBruto / receita) * 100) : 0;

  // Despesas operacionais: contas a pagar com vencimento no período.
  const payables = await prisma.financialEntry.findMany({
    where: {
      organizationId: org,
      kind: "pagar",
      dueDate: { gte: start, lte: now },
    },
    select: { amount: true },
  });
  const despesas = round2(payables.reduce((a, p) => a + money(p.amount), 0));
  const resultado = round2(lucroBruto - despesas);

  return {
    series,
    totalEntradas: round2(totalEntradas),
    totalSaidas: round2(totalSaidas),
    saldo: round2(totalEntradas - totalSaidas),
    dre: { receita, cmv, lucroBruto, margemBruta, despesas, resultado },
    hasData: paid.length > 0 || sales.length > 0,
  };
}
