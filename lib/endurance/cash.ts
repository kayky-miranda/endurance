import "server-only";
import { prisma } from "@/lib/db";
import { money } from "./money";

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface CashBreakdown {
  opening: number;
  cashSales: number; // vendas em dinheiro vinculadas à sessão
  suprimentos: number;
  sangrias: number;
  expected: number; // dinheiro esperado na gaveta
  salesTotal: number; // faturamento total da sessão (todas as formas)
  salesCount: number;
}

export interface OpenSessionView {
  id: string;
  openedBy: string;
  openedAt: string;
  openingAmount: number;
  breakdown: CashBreakdown;
  movements: {
    id: string;
    type: "suprimento" | "sangria";
    amount: number;
    reason: string;
    quando: string;
  }[];
}

export interface ClosedSessionRow {
  id: string;
  operator: string;
  openedAt: string;
  closedAt: string;
  openingAmount: number;
  expectedAmount: number;
  countedAmount: number;
  difference: number;
}

export interface OtherOpenSession {
  id: string;
  operator: string;
  openedAt: string;
  expected: number;
}

export interface CaixaOverview {
  open: OpenSessionView | null;
  others: OtherOpenSession[]; // caixas de outros operadores (visível p/ gestores)
  history: ClosedSessionRow[];
}

/**
 * Caixa aberto de um operador específico (multi-caixa: cada operador tem o seu).
 * Sem userId, retorna qualquer caixa aberto da org (compat. com chamadas legadas).
 */
export async function getOpenSession(org: string, userId?: string) {
  return prisma.cashSession.findFirst({
    where: {
      organizationId: org,
      status: "aberto",
      ...(userId ? { userId } : {}),
    },
    orderBy: { openedAt: "desc" },
  });
}

/** Calcula o esperado em dinheiro e os totais de uma sessão. */
async function computeBreakdown(
  sessionId: string,
  openingAmount: number,
): Promise<CashBreakdown> {
  // Somas feitas NO BANCO e em paralelo. Antes: duas consultas em fila, e
  // todas as vendas do turno com os pagamentos trazidas para a memória só para
  // somar três números — com centenas de vendas por dia, centenas de linhas.
  const [porTipo, vendas, dinheiro] = await Promise.all([
    prisma.cashMovement.groupBy({
      by: ["type"],
      where: { sessionId },
      _sum: { amount: true },
    }),
    prisma.sale.aggregate({
      where: { cashSessionId: sessionId },
      _sum: { total: true },
      _count: true,
    }),
    prisma.salePayment.aggregate({
      where: { method: "dinheiro", sale: { cashSessionId: sessionId } },
      _sum: { amount: true },
    }),
  ]);
  const somaDo = (tipo: string) =>
    round2(money(porTipo.find((t) => t.type === tipo)?._sum.amount ?? 0));
  const suprimentos = somaDo("suprimento");
  const sangrias = somaDo("sangria");
  const cashSales = round2(money(dinheiro._sum.amount ?? 0));
  const salesTotal = round2(money(vendas._sum.total ?? 0));
  const salesCount = vendas._count;

  const expected = round2(openingAmount + cashSales + suprimentos - sangrias);
  return {
    opening: round2(openingAmount),
    cashSales,
    suprimentos,
    sangrias,
    expected,
    salesTotal,
    salesCount,
  };
}

export async function getCaixaOverview(
  org: string,
  userId: string,
  role: string = "MEMBER",
): Promise<CaixaOverview> {
  const isManager = role === "OWNER" || role === "ADMIN";

  // 1ª onda: tudo que só depende da org — em PARALELO. Antes eram cinco
  // consultas em fila (operadores → caixa aberto → outros caixas → histórico),
  // e cada ida ao banco custa a distância até ele.
  const [users, open, otherOpen, closed] = await Promise.all([
    // Mapa de nomes de operadores da org (para exibir quem abriu cada caixa).
    prisma.user.findMany({
      where: { organizationId: org },
      select: { id: true, name: true },
    }),
    getOpenSession(org, userId),
    // Caixas de outros operadores ainda abertos (visível apenas para gestores).
    isManager
      ? prisma.cashSession.findMany({
          where: {
            organizationId: org,
            status: "aberto",
            userId: { not: userId },
          },
          orderBy: { openedAt: "desc" },
        })
      : Promise.resolve([]),
    prisma.cashSession.findMany({
      where: { organizationId: org, status: "fechado" },
      orderBy: { closedAt: "desc" },
      take: 15,
    }),
  ]);
  const nameById = new Map(users.map((u) => [u.id, u.name]));

  // 2ª onda: o que depende dos caixas abertos — também em paralelo, inclusive
  // o resumo de cada caixa de outro operador (antes, um por vez: N+1).
  const [openDetail, otherBreakdowns] = await Promise.all([
    open
      ? Promise.all([
          computeBreakdown(open.id, money(open.openingAmount)),
          prisma.cashMovement.findMany({
            where: { sessionId: open.id },
            orderBy: { createdAt: "desc" },
          }),
        ])
      : Promise.resolve(null),
    Promise.all(
      otherOpen.map((o) => computeBreakdown(o.id, money(o.openingAmount))),
    ),
  ]);

  let openView: OpenSessionView | null = null;
  if (open && openDetail) {
    const [breakdown, movements] = openDetail;
    openView = {
      id: open.id,
      openedBy: open.userId ? (nameById.get(open.userId) ?? "—") : "—",
      openedAt: open.openedAt.toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
      openingAmount: money(open.openingAmount),
      breakdown,
      movements: movements.map((m) => ({
        id: m.id,
        type: m.type as "suprimento" | "sangria",
        amount: money(m.amount),
        reason: m.reason,
        quando: m.createdAt.toLocaleString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      })),
    };
  }

  const others: OtherOpenSession[] = [];
  {
    for (const [i, o] of otherOpen.entries()) {
      const b = otherBreakdowns[i];
      others.push({
        id: o.id,
        operator: o.userId ? (nameById.get(o.userId) ?? "—") : "—",
        openedAt: o.openedAt.toLocaleString("pt-BR", {
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }),
        expected: b.expected,
      });
    }
  }

  const history: ClosedSessionRow[] = closed.map((s) => ({
    id: s.id,
    operator: s.userId ? (nameById.get(s.userId) ?? "—") : "—",
    openedAt: s.openedAt.toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }),
    closedAt: (s.closedAt ?? s.openedAt).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }),
    openingAmount: money(s.openingAmount),
    expectedAmount: money(s.expectedAmount),
    countedAmount: money(s.countedAmount),
    difference: money(s.difference),
  }));

  return { open: openView, others, history };
}

export async function openCash(
  org: string,
  userId: string,
  openingAmount: number,
): Promise<{ ok: boolean; error?: string }> {
  const existing = await getOpenSession(org, userId);
  if (existing) return { ok: false, error: "Você já tem um caixa aberto." };
  const amount = Math.max(0, round2(Number(openingAmount) || 0));
  try {
    await prisma.cashSession.create({
      data: {
        organizationId: org,
        userId,
        openingAmount: amount,
        status: "aberto",
      },
    });
  } catch (e) {
    // Dois cliques/abas ao mesmo tempo: os dois passavam pela leitura acima e
    // abriam DOIS caixas — as vendas se dividiam entre eles. O índice único
    // parcial "um caixa aberto por operador" (migração da auditoria do PDV,
    // D64) recusa o segundo; aqui ele vira a mensagem de sempre.
    if ((e as { code?: string }).code === "P2002")
      return { ok: false, error: "Você já tem um caixa aberto." };
    throw e;
  }
  return { ok: true };
}

export async function addMovement(
  org: string,
  userId: string,
  type: "suprimento" | "sangria",
  amount: number,
  reason: string,
): Promise<{ ok: boolean; error?: string }> {
  const open = await getOpenSession(org, userId);
  if (!open) return { ok: false, error: "Você não tem caixa aberto." };
  const value = round2(Number(amount) || 0);
  if (value <= 0)
    return { ok: false, error: "Informe um valor maior que zero." };
  if (type !== "suprimento" && type !== "sangria")
    return { ok: false, error: "Tipo inválido." };
  if (type === "sangria") {
    const b = await computeBreakdown(open.id, money(open.openingAmount));
    if (value > b.expected)
      return {
        ok: false,
        error: "Sangria maior que o dinheiro disponível em caixa.",
      };
  }
  await prisma.cashMovement.create({
    data: {
      sessionId: open.id,
      type,
      amount: value,
      reason: (reason ?? "").trim().slice(0, 120),
      userId,
    },
  });
  return { ok: true };
}

export async function closeCash(
  org: string,
  userId: string,
  countedAmount: number,
  note: string,
): Promise<{ ok: boolean; error?: string }> {
  const open = await getOpenSession(org, userId);
  if (!open) return { ok: false, error: "Você não tem caixa aberto." };
  const breakdown = await computeBreakdown(open.id, money(open.openingAmount));
  const counted = round2(Number(countedAmount) || 0);
  const difference = round2(counted - breakdown.expected);
  // Condicional: fechar duas vezes (duplo clique, duas abas) não regrava a
  // conferência com números de outro instante.
  const fechou = await prisma.cashSession.updateMany({
    where: { id: open.id, organizationId: org, status: "aberto" },
    data: {
      status: "fechado",
      countedAmount: counted,
      expectedAmount: breakdown.expected,
      difference,
      note: (note ?? "").trim().slice(0, 200),
      closedAt: new Date(),
    },
  });
  if (fechou.count === 0) return { ok: false, error: "Este caixa já foi fechado." };
  return { ok: true };
}
