import "server-only";
import { prisma, type Tx } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { money } from "./money";
import { hojeNaAgenda, inicioDoMesReal } from "./scheduling";
import { PAGE_SIZE, clampPage, pageMeta, type PageMeta } from "./pagination";

const round2 = (n: number) => Math.round(n * 100) / 100;

const PAY_LABEL: Record<string, string> = {
  dinheiro: "Dinheiro",
  credito: "Crédito",
  prazo: "A prazo",
  debito: "Débito",
  pix: "Pix",
};

// Prazo de compensação por forma de pagamento (dias). Crédito vira recebível.
const SETTLE_DAYS: Record<string, number> = {
  dinheiro: 0,
  pix: 0,
  debito: 1,
  credito: 30,
};

export interface SaleReceivableInput {
  organizationId: string;
  saleId: string;
  saleCode: string;
  when: Date;
  payments: { method: string; amount: number }[];
  /** Vencimentos da parte "a prazo" (pedido de venda faturado, D71). */
  parcelas?: { venc: string; valor: number }[];
}

/**
 * Gera os recebíveis de uma venda. Dinheiro/Pix/Débito entram como já recebidos;
 * Crédito vira conta a receber com vencimento em 30 dias (compensação do cartão).
 * Aceita um client de transação para rodar atomicamente com a venda.
 */
export async function createReceivablesForSale(
  i: SaleReceivableInput,
  db: Tx | typeof prisma = prisma,
): Promise<void> {
  const aPrazo = (i.parcelas ?? []).map((p, k, l) => ({
    organizationId: i.organizationId,
    kind: "receber",
    description: `Venda ${i.saleCode} · A prazo ${k + 1}/${l.length}`,
    category: "Vendas",
    amount: round2(p.valor),
    status: "pendente",
    method: "prazo",
    saleId: i.saleId,
    dueDate: new Date(`${p.venc}T12:00:00-03:00`),
  }));
  if (aPrazo.length) await db.financialEntry.createMany({ data: aPrazo });
  const data = i.payments
    .filter((p) => p.amount > 0 && !(p.method === "prazo" && aPrazo.length))
    .map((p) => {
      const days = SETTLE_DAYS[p.method] ?? 0;
      const due = new Date(i.when);
      due.setDate(due.getDate() + days);
      const settled = days === 0;
      return {
        organizationId: i.organizationId,
        kind: "receber",
        description: `Venda ${i.saleCode} · ${PAY_LABEL[p.method] ?? p.method}`,
        category: "Vendas",
        amount: round2(p.amount),
        status: settled ? "pago" : "pendente",
        method: p.method,
        saleId: i.saleId,
        dueDate: due,
        paidAt: settled ? i.when : null,
      };
    });
  if (data.length > 0) await db.financialEntry.createMany({ data });
}

/**
 * Gera o recebível de uma CONSULTA atendida (financeiro da clínica).
 * IDEMPOTENTE por appointmentId — chamar de novo não duplica. Recebível fica
 * "pendente" (a baixa acontece no financeiro quando o pagamento é confirmado).
 */
export async function createReceivableForAppointment(
  i: {
    organizationId: string;
    appointmentId: string;
    amount: number;
    patientName: string;
    when: Date;
  },
  db: Tx | typeof prisma = prisma,
): Promise<void> {
  if (i.amount <= 0) return;
  const existing = await db.financialEntry.findFirst({
    where: { organizationId: i.organizationId, appointmentId: i.appointmentId },
    select: { id: true },
  });
  if (existing) return;
  await db.financialEntry.create({
    data: {
      organizationId: i.organizationId,
      kind: "receber",
      description: `Consulta · ${i.patientName || "paciente"}`,
      category: "Consultas",
      amount: round2(i.amount),
      status: "pendente",
      appointmentId: i.appointmentId,
      dueDate: i.when,
    },
  });
}

export interface FinanceRow {
  /** Centro de custo do título (contas a pagar de compras, D70). */
  costCenter?: string;
  id: string;
  description: string;
  category: string;
  amount: number;
  /** "cancelado": recebível de venda cancelada (D64) — não conta em nada. */
  status: "pendente" | "pago" | "cancelado";
  dueDate: string;
  overdue: boolean;
  method: string;
}

export interface FinanceOverview {
  kpis: {
    aReceber: number;
    aPagar: number;
    saldoPrevisto: number;
    vencidos: number;
    recebidoMes: number;
    pagoMes: number;
  };
  receber: FinanceRow[];
  pagar: FinanceRow[];
  receberMeta: PageMeta;
  pagarMeta: PageMeta;
}

function toRow(e: {
  id: string;
  description: string;
  category: string;
  amount: number;
  status: string;
  dueDate: Date;
  method: string;
}): FinanceRow {
  const today = hojeNaAgenda();
  return {
    id: e.id,
    description: e.description,
    category: e.category,
    amount: e.amount,
    status: e.status as FinanceRow["status"],
    method: e.method,
    dueDate: e.dueDate.toLocaleDateString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }),
    overdue: e.status === "pendente" && e.dueDate < today,
  };
}

/**
 * Colunas ordenáveis das listas do financeiro. WHITELIST — o valor vai direto
 * para o `orderBy` do Prisma, então nada vindo da URL escapa desta lista.
 */
export const FINANCE_SORT_FIELDS = [
  "dueDate",
  "description",
  "category",
  "amount",
  "status",
] as const;

export async function getFinanceOverview(
  org: string,
  pages: {
    receber?: number;
    pagar?: number;
    sort?: { field: string; dir: "asc" | "desc" };
  } = {},
): Promise<FinanceOverview> {
  // T5: vencimento é data gravada ao meio-dia (hora de parede), então "hoje"
  // é a meia-noite de Brasília nessa convenção; paidAt é instante real.
  const today = hojeNaAgenda();
  const startMonth = inicioDoMesReal();

  // Ordenação escolhida pelo usuário; sem ela, pendentes primeiro por
  // vencimento (o que precisa de ação aparece no topo).
  const sortField = FINANCE_SORT_FIELDS.includes(
    (pages.sort?.field ?? "") as (typeof FINANCE_SORT_FIELDS)[number],
  )
    ? (pages.sort!.field as string)
    : null;
  const orderBy = sortField
    ? [{ [sortField]: pages.sort!.dir }]
    : [{ status: "asc" as const }, { dueDate: "asc" as const }];

  const list = (kind: string, page: number) =>
    prisma.financialEntry.findMany({
      where: { organizationId: org, kind },
      orderBy,
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
  // KPIs agregados no banco — nada de carregar todos os lançamentos.
  // Uma onda só: KPIs, contagens e as páginas pedidas das duas listas. As
  // listas só esperavam as contagens para ajustar a página — refaz-se a
  // consulta só se a pedida passar do fim (antes: duas ondas em fila).
  const pedidaReceber = clampPage(pages.receber, Number.MAX_SAFE_INTEGER);
  const pedidaPagar = clampPage(pages.pagar, Number.MAX_SAFE_INTEGER);
  const [
    pendentes,
    pagosMes,
    vencidos,
    receberTotal,
    pagarTotal,
    receberPedida,
    pagarPedida,
  ] = await Promise.all([
    prisma.financialEntry.groupBy({
      by: ["kind"],
      where: { organizationId: org, status: "pendente" },
      _sum: { amount: true },
    }),
    prisma.financialEntry.groupBy({
      by: ["kind"],
      where: {
        organizationId: org,
        status: "pago",
        paidAt: { gte: startMonth },
      },
      _sum: { amount: true },
    }),
    prisma.financialEntry.count({
      where: {
        organizationId: org,
        status: "pendente",
        dueDate: { lt: today },
      },
    }),
    prisma.financialEntry.count({
      where: { organizationId: org, kind: "receber" },
    }),
    prisma.financialEntry.count({
      where: { organizationId: org, kind: "pagar" },
    }),
    list("receber", pedidaReceber),
    list("pagar", pedidaPagar),
  ]);
  const sumOf = (rows: typeof pendentes, kind: string) =>
    money(rows.find((r) => r.kind === kind)?._sum.amount);
  const aReceber = sumOf(pendentes, "receber");
  const aPagar = sumOf(pendentes, "pagar");

  const receberPage = clampPage(pages.receber, receberTotal);
  const pagarPage = clampPage(pages.pagar, pagarTotal);
  const [receberRows, pagarRows] = await Promise.all([
    receberPage === pedidaReceber
      ? receberPedida
      : list("receber", receberPage),
    pagarPage === pedidaPagar ? pagarPedida : list("pagar", pagarPage),
  ]);
  const idsCentro = [
    ...new Set(pagarRows.map((e) => e.costCenterId).filter((x): x is string => Boolean(x))),
  ];
  const listaCentros = idsCentro.length
    ? await prisma.costCenter.findMany({
        where: { organizationId: org, id: { in: idsCentro } },
        select: { id: true, name: true },
      })
    : [];
  const centros = new Map(listaCentros.map((c) => [c.id, c.name]));

  return {
    kpis: {
      aReceber,
      aPagar,
      saldoPrevisto: round2(aReceber - aPagar),
      vencidos,
      recebidoMes: sumOf(pagosMes, "receber"),
      pagoMes: sumOf(pagosMes, "pagar"),
    },
    receber: receberRows.map((e) => toRow({ ...e, amount: money(e.amount) })),
    pagar: pagarRows.map((e) => ({
      ...toRow({ ...e, amount: money(e.amount) }),
      costCenter: e.costCenterId ? (centros.get(e.costCenterId) ?? "") : "",
    })),
    receberMeta: pageMeta(receberPage, receberTotal),
    pagarMeta: pageMeta(pagarPage, pagarTotal),
  };
}

export async function markEntryPaid(
  org: string,
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const e = await prisma.financialEntry.findUnique({ where: { id } });
  if (!e || e.organizationId !== org)
    return { ok: false, error: "Lançamento não encontrado." };
  if (e.status === "pago") return { ok: true };
  // Recebível de venda cancelada não volta à vida por um clique em "Receber".
  if (e.status === "cancelado")
    return { ok: false, error: "Lançamento cancelado junto com a venda." };
  // Compras (D65): título travado por divergência da conferência.
  if (e.bloqueado)
    return {
      ok: false,
      error: "Pagamento bloqueado: a nota deste título tem divergência a revisar em Compras.",
    };
  await prisma.financialEntry.update({
    where: { id },
    data: { status: "pago", paidAt: new Date() },
  });
  return { ok: true };
}

export interface NewEntryInput {
  kind: "receber" | "pagar";
  description: string;
  category: string;
  amount: number;
  dueDate: string; // yyyy-mm-dd
}

export async function createEntry(
  org: string,
  input: NewEntryInput,
): Promise<{ ok: boolean; error?: string }> {
  const description = (input.description ?? "").trim();
  if (!description) return { ok: false, error: "Informe a descrição." };
  const amount = round2(Number(input.amount) || 0);
  if (amount <= 0) return { ok: false, error: "Informe um valor válido." };
  const kind = input.kind === "pagar" ? "pagar" : "receber";
  const due = input.dueDate
    ? new Date(input.dueDate + "T12:00:00")
    : new Date();
  if (Number.isNaN(due.getTime()))
    return { ok: false, error: "Data de vencimento inválida." };
  await prisma.financialEntry.create({
    data: {
      organizationId: org,
      kind,
      description: description.slice(0, 120),
      category: (input.category ?? "").trim().slice(0, 40) || "Outros",
      amount,
      status: "pendente",
      dueDate: due,
    },
  });
  return { ok: true };
}
