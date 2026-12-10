import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { money } from "./money";
import { T } from "./sql";
import {
  FUSO_DA_AGENDA,
  dataDeHojeNaAgenda,
  inicioDoDiaReal,
} from "./scheduling";

const DIA_MS = 86_400_000;

export interface SalesSummary {
  days: number;
  faturamento: number;
  vendas: number;
  ticketMedio: number;
  itens: number;
  hojeFaturamento: number;
  hojeVendas: number;
  topProdutos: { name: string; qty: number; revenue: number }[];
  pagamentos: { method: string; amount: number }[];
  porDia: { date: string; total: number }[];
  vendedores: { name: string; total: number; vendas: number }[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Agrega as vendas reais da organização em KPIs e séries para o painel.
 * Tudo agregado NO BANCO (aggregate/groupBy/SQL) — nada de carregar as vendas
 * do período em memória: com 100k vendas/ano o custo fica no Postgres.
 */
export async function getSalesSummary(
  orgId: string,
  days = 30,
  /**
   * Escopo por registro: quando informado, o painel considera SÓ as vendas
   * deste vendedor (usado para quem não tem a permissão `sales.view_all`).
   */
  sellerId?: string | null,
): Promise<SalesSummary> {
  // Dia de BRASÍLIA, como instante real (T5). `createdAt` é carimbo do banco;
  // com o servidor em UTC, `setHours(0)` fazia o dia virar às 21h e as vendas
  // da noite caírem no dia seguinte. Sem horário de verão: dias de 24 h.
  const startToday = inicioDoDiaReal();
  const since = new Date(startToday.getTime() - (days - 1) * DIA_MS);

  // Filtro de vendedor para o Prisma e para o SQL cru (parametrizado nos dois).
  const sellerWhere = sellerId ? { userId: sellerId } : {};
  const sqlSeller = sellerId
    ? Prisma.sql`AND s."userId" = ${sellerId}`
    : Prisma.empty;

  const [agg, aggToday, payRows, topRows, dayRows, sellerRows] =
    await Promise.all([
      prisma.sale.aggregate({
        where: {
          organizationId: orgId,
          createdAt: { gte: since },
          ...sellerWhere,
        },
        _count: true,
        _sum: { total: true, itemsCount: true },
      }),
      prisma.sale.aggregate({
        where: {
          organizationId: orgId,
          createdAt: { gte: startToday },
          ...sellerWhere,
        },
        _count: true,
        _sum: { total: true },
      }),
      prisma.salePayment.groupBy({
        by: ["method"],
        where: {
          sale: {
            organizationId: orgId,
            createdAt: { gte: since },
            ...sellerWhere,
          },
        },
        _sum: { amount: true },
      }),
      prisma.$queryRaw<{ name: string; qty: number; revenue: number }[]>`
        SELECT i."name",
               SUM(i."quantity")::int                         AS qty,
               SUM(i."quantity" * i."unitPrice")::float8      AS revenue
        FROM ${T("SaleItem")} i
        JOIN ${T("Sale")} s ON s."id" = i."saleId"
        WHERE s."organizationId" = ${orgId} AND s."createdAt" >= ${since} ${sqlSeller}
          AND s."canceledAt" IS NULL
        GROUP BY i."name"
        ORDER BY qty DESC
        LIMIT 5`,
      prisma.$queryRaw<{ date: string; total: number }[]>`
        SELECT to_char(
                 date_trunc('day', (s."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${FUSO_DA_AGENDA}),
                 'YYYY-MM-DD'
               ) AS date,
               SUM(s."total")::float8                                  AS total
        FROM ${T("Sale")} s
        WHERE s."organizationId" = ${orgId} AND s."createdAt" >= ${since} ${sqlSeller}
          AND s."canceledAt" IS NULL
        GROUP BY 1`,
      prisma.$queryRaw<{ name: string; total: number; vendas: number }[]>`
        SELECT COALESCE(u."name", '—') AS name,
               SUM(s."total")::float8  AS total,
               COUNT(*)::int           AS vendas
        FROM ${T("Sale")} s
        LEFT JOIN ${T("User")} u ON u."id" = s."userId"
        WHERE s."organizationId" = ${orgId} AND s."createdAt" >= ${since} ${sqlSeller}
          AND s."canceledAt" IS NULL
        GROUP BY 1
        ORDER BY total DESC
        LIMIT 5`,
    ]);

  const faturamento = money(agg._sum.total ?? 0);
  const vendas = agg._count;

  const pagamentos = payRows
    .map((p) => ({
      method: p.method,
      amount: round2(money(p._sum.amount ?? 0)),
    }))
    .sort((a, b) => b.amount - a.amount);

  const topProdutos = topRows.map((r) => ({
    name: r.name,
    qty: r.qty,
    revenue: round2(r.revenue),
  }));

  // Série diária contínua (preenche dias sem venda com 0).
  const byDay = new Map(dayRows.map((r) => [r.date, r.total]));
  const span = Math.min(days, 14);
  const porDia: { date: string; total: number }[] = [];
  for (let i = span - 1; i >= 0; i--) {
    // Mesma data de Brasília que o SQL usou para agrupar.
    const key = dataDeHojeNaAgenda(new Date(startToday.getTime() - i * DIA_MS));
    porDia.push({ date: key, total: round2(byDay.get(key) ?? 0) });
  }

  const vendedores = sellerRows.map((r) => ({
    name: r.name,
    total: round2(r.total),
    vendas: r.vendas,
  }));

  return {
    days,
    faturamento: round2(faturamento),
    vendas,
    ticketMedio: round2(vendas ? faturamento / vendas : 0),
    itens: agg._sum.itemsCount ?? 0,
    hojeFaturamento: round2(money(aggToday._sum.total ?? 0)),
    hojeVendas: aggToday._count,
    topProdutos,
    pagamentos,
    porDia,
    vendedores,
  };
}
