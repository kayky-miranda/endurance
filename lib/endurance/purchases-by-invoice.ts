import "server-only";
import { prisma } from "@/lib/db";
import { money } from "./money";
import { periodo, type FiltrosQuadro } from "./purchasing-board";

/**
 * Compras EFETIVADAS: notas conferidas (D70). O painel somava só pedidos — a
 * empresa que compra direto, sem emitir pedido, via R$ 0. CT-e fica fora do
 * valor de mercadoria e aparece como frete. Sem período: últimos 6 meses.
 */
export async function getComprasPorNota(org: string, f: FiltrosQuadro = {}) {
  const dhEmi = periodo(f) ?? { gte: new Date(Date.now() - 183 * 864e5) };
  const base = {
    organizationId: org,
    etapa: "conferido",
    situacao: "autorizada",
    dhEmi,
    ...(f.fornecedor ? { supplierId: f.fornecedor } : {}),
    ...(f.centro ? { costCenterId: f.centro } : {}),
    ...(f.produto ? { items: { some: { productId: f.produto } } } : {}),
  };
  const mercadoria = { ...base, modelo: { not: "57" } };
  const [tot, frete, porForn, porCentro, itens] = await Promise.all([
    prisma.importedInvoice.aggregate({ where: mercadoria, _sum: { total: true }, _count: true }),
    prisma.importedInvoice.aggregate({ where: { ...base, modelo: "57" }, _sum: { total: true }, _count: true }),
    prisma.importedInvoice.groupBy({
      by: ["emitCnpj", "emitNome"],
      where: mercadoria,
      _sum: { total: true },
      _count: true,
      orderBy: { _sum: { total: "desc" } },
      take: 10,
    }),
    prisma.importedInvoice.groupBy({ by: ["costCenterId"], where: mercadoria, _sum: { total: true }, _count: true }),
    prisma.importedInvoiceItem.findMany({
      where: { organizationId: org, productId: f.produto ? f.produto : { not: null }, invoice: mercadoria },
      select: { productId: true, unitCost: true },
      orderBy: { invoice: { dhEmi: "desc" } },
      take: 3000,
    }),
  ]);

  // Evolução do preço de aquisição: primeira × última compra no período.
  const preco = new Map<string, { primeiro: number; ultimo: number; n: number }>();
  for (const i of itens) {
    const v = Number(i.unitCost);
    const c = preco.get(i.productId!);
    if (!c) preco.set(i.productId!, { primeiro: v, ultimo: v, n: 1 });
    else {
      c.primeiro = v; // a lista vem da mais nova para a mais antiga
      c.n++;
    }
  }
  const varia = [...preco.entries()]
    .filter(([, c]) => c.n > 1 && c.primeiro > 0 && c.primeiro !== c.ultimo)
    .map(([id, c]) => ({ id, ...c, pct: Math.round(((c.ultimo - c.primeiro) / c.primeiro) * 1000) / 10 }))
    .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))
    .slice(0, 8);
  const [nomes, centros] = await Promise.all([
    prisma.product.findMany({
      where: { organizationId: org, id: { in: varia.map((v) => v.id) } },
      select: { id: true, name: true },
    }),
    prisma.costCenter.findMany({ where: { organizationId: org }, select: { id: true, name: true } }),
  ]);
  const nome = new Map(nomes.map((n) => [n.id, n.name]));
  const centro = new Map(centros.map((c) => [c.id, c.name]));
  return {
    total: money(tot._sum.total),
    notas: tot._count,
    frete: money(frete._sum.total),
    ctes: frete._count,
    fornecedores: porForn.map((x) => ({ name: x.emitNome || x.emitCnpj, value: money(x._sum.total), n: x._count })),
    centros: porCentro
      .map((x) => ({
        name: x.costCenterId ? (centro.get(x.costCenterId) ?? "Centro removido") : "Sem centro de custo",
        value: money(x._sum.total),
        n: x._count,
      }))
      .sort((a, b) => b.value - a.value),
    precos: varia
      .filter((v) => nome.has(v.id))
      .map((v) => ({ name: nome.get(v.id)!, primeiro: v.primeiro, ultimo: v.ultimo, pct: v.pct })),
  };
}
