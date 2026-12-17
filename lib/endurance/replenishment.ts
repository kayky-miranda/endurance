import "server-only";
import { prisma } from "@/lib/db";
import { money } from "./money";

export type ReplenLevel = "rompido" | "critico" | "atencao" | "ok";

export interface ReplenItem {
  id: string;
  name: string;
  stock: number;
  avgDaily: number;
  forecast7: number;
  forecast14: number;
  daysLeft: number | null;
  suggestedQty: number;
  estCost: number;
  level: ReplenLevel;
  /** Estoque mínimo do cadastro (0 = não definido). */
  minStock: number;
  /** Fornecedor preferido (menor custo vinculado) — para gerar o pedido. */
  supplierId: string | null;
  supplierName: string;
  unitCost: number;
}

export interface Replenishment {
  items: ReplenItem[]; // só os que precisam de reposição (suggestedQty > 0)
  totalCost: number;
  needing: number;
}

const round = (n: number, d = 1) => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

/**
 * Previsão de demanda + reposição automática. Usa a média de venda/dia (janela)
 * para projetar demanda (7/14 dias) e sugerir quanto comprar para cobrir
 * `coverageDays`. Tudo escopado por organização e com agregação enxuta.
 */
export async function getReplenishment(
  orgId: string,
  opts?: { windowDays?: number; coverageDays?: number },
): Promise<Replenishment> {
  const windowDays = opts?.windowDays ?? 14;
  const coverageDays = opts?.coverageDays ?? 14;
  const since = new Date();
  since.setDate(since.getDate() - windowDays);

  const products = await prisma.product.findMany({
    where: { organizationId: orgId },
  });
  if (products.length === 0) return { items: [], totalCost: 0, needing: 0 };

  // `productId: { in: [...] }` removido: era redundante (sale.organizationId
  // já escopa a empresa) e levava todos os ids do catálogo no parâmetro.
  const [sales, vinculos] = await Promise.all([
    prisma.saleItem.findMany({
      where: { sale: { organizationId: orgId, createdAt: { gte: since } } },
      select: { productId: true, quantity: true },
    }),
    prisma.productSupplier.findMany({
      where: { organizationId: orgId, supplier: { status: "ativo" } },
      select: { productId: true, unitCost: true, supplierId: true, supplier: { select: { name: true } } },
    }),
  ]);
  // Fornecedor preferido: o de menor custo informado (sem custo, o primeiro).
  const preferido = new Map<string, { id: string; name: string; cost: number }>();
  for (const v of vinculos) {
    const cost = money(v.unitCost);
    const cur = preferido.get(v.productId);
    if (!cur || (cost > 0 && (cur.cost <= 0 || cost < cur.cost)))
      preferido.set(v.productId, { id: v.supplierId, name: v.supplier.name, cost });
  }
  const sold = new Map<string, number>();
  for (const it of sales)
    if (it.productId)
      sold.set(it.productId, (sold.get(it.productId) ?? 0) + it.quantity);

  const items: ReplenItem[] = [];
  let totalCost = 0;
  let needing = 0;

  for (const p of products) {
    const avgDaily = (sold.get(p.id) ?? 0) / windowDays;
    const daysLeft = avgDaily > 0 ? p.stock / avgDaily : null;

    // Cobertura pela demanda E o estoque mínimo do cadastro (auditoria de
    // 11/12: o mínimo existia no banco e era ignorado — produto parado abaixo
    // do mínimo aparecia como "ok").
    const minStock = Math.max(0, p.minStock ?? 0);
    let suggestedQty = Math.max(
      0,
      Math.ceil(avgDaily * coverageDays) - p.stock,
      minStock - p.stock,
    );
    // Sem venda recente e sem mínimo definido: reposição modesta do que está
    // quase acabando (comportamento anterior, mantido só sem mínimo).
    if (avgDaily === 0 && minStock === 0 && p.stock <= 3)
      suggestedQty = Math.max(suggestedQty, 5);

    let level: ReplenLevel = "ok";
    if (p.stock <= 0) level = "rompido";
    else if ((daysLeft !== null && daysLeft <= 3) || (minStock > 0 && p.stock < minStock))
      level = "critico";
    else if ((daysLeft !== null && daysLeft <= 7) || p.stock <= 5)
      level = "atencao";

    const forn = preferido.get(p.id);
    const unitCost = forn && forn.cost > 0 ? forn.cost : money(p.cost);
    const estCost = round(suggestedQty * unitCost, 2);
    if (suggestedQty > 0) {
      needing++;
      totalCost += estCost;
    }

    items.push({
      id: p.id,
      name: p.name,
      stock: p.stock,
      avgDaily: round(avgDaily, 2),
      forecast7: Math.ceil(avgDaily * 7),
      forecast14: Math.ceil(avgDaily * 14),
      daysLeft: daysLeft === null ? null : round(daysLeft),
      suggestedQty,
      estCost,
      level,
      minStock,
      supplierId: forn?.id ?? null,
      supplierName: forn?.name ?? "",
      unitCost: round(unitCost, 2),
    });
  }

  const lvl: Record<ReplenLevel, number> = {
    rompido: 0,
    critico: 1,
    atencao: 2,
    ok: 3,
  };
  const needList = items
    .filter((i) => i.suggestedQty > 0)
    .sort(
      (a, b) =>
        lvl[a.level] - lvl[b.level] ||
        (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999),
    );

  return { items: needList, totalCost: round(totalCost, 2), needing };
}


// ---------------------------------------------------------------------------
// Reposição → compra em um clique (F8 da auditoria; compras D65).
//
// Agrupa os itens escolhidos pelo fornecedor preferido: um PEDIDO por
// fornecedor (em rascunho, passando pela política de aprovação) e uma
// SOLICITAÇÃO com o que não tem fornecedor vinculado (alguém decide de quem
// comprar). Nada é enviado ao fornecedor sozinho.
// ---------------------------------------------------------------------------

export async function gerarComprasDaReposicao(
  orgId: string,
  linhas: { productId: string; qty: number }[],
  actor: { id: string; name: string },
): Promise<{
  ok: boolean;
  error?: string;
  pedidos: { id: string; fornecedor: string; total: number; estado: string | null }[];
  solicitacao: { id: string; itens: number } | null;
}> {
  const pedidas = new Map<string, number>();
  for (const l of linhas ?? []) {
    const q = Math.trunc(Number(l.qty) || 0);
    if (l.productId && q > 0) pedidas.set(l.productId, (pedidas.get(l.productId) ?? 0) + q);
  }
  if (!pedidas.size) return { ok: false, error: "Escolha ao menos um produto com quantidade.", pedidos: [], solicitacao: null };

  const [produtos, vinculos] = await Promise.all([
    prisma.product.findMany({
      where: { organizationId: orgId, id: { in: [...pedidas.keys()] } },
      select: { id: true, name: true, cost: true },
    }),
    prisma.productSupplier.findMany({
      where: { organizationId: orgId, productId: { in: [...pedidas.keys()] }, supplier: { status: "ativo" } },
      select: { productId: true, unitCost: true, supplierId: true, supplier: { select: { name: true, leadTimeDays: true, paymentTermDays: true } } },
    }),
  ]);
  if (produtos.length !== pedidas.size)
    return { ok: false, error: "Produto não encontrado no seu espaço.", pedidos: [], solicitacao: null };

  type Forn = { id: string; name: string; cost: number; lead: number; prazo: number };
  const pref = new Map<string, Forn>();
  for (const v of vinculos) {
    const cost = money(v.unitCost);
    const cur = pref.get(v.productId);
    if (!cur || (cost > 0 && (cur.cost <= 0 || cost < cur.cost)))
      pref.set(v.productId, { id: v.supplierId, name: v.supplier.name, cost, lead: v.supplier.leadTimeDays, prazo: v.supplier.paymentTermDays });
  }

  const porFornecedor = new Map<string, { forn: Forn; itens: { productId: string; name: string; quantity: number; unitCost: number }[] }>();
  const semFornecedor: { productId: string; name: string; quantity: number; estimatedUnitCost: number }[] = [];
  for (const p of produtos) {
    const qty = pedidas.get(p.id)!;
    const f = pref.get(p.id);
    if (!f) {
      semFornecedor.push({ productId: p.id, name: p.name, quantity: qty, estimatedUnitCost: money(p.cost) });
      continue;
    }
    const g = porFornecedor.get(f.id) ?? { forn: f, itens: [] };
    g.itens.push({ productId: p.id, name: p.name, quantity: qty, unitCost: f.cost > 0 ? f.cost : money(p.cost) });
    porFornecedor.set(f.id, g);
  }

  const { aplicarPolitica } = await import("./order-approval");
  const pedidos: { id: string; fornecedor: string; total: number; estado: string | null }[] = [];
  for (const { forn, itens } of porFornecedor.values()) {
    const total = round(itens.reduce((a, i) => a + i.quantity * i.unitCost, 0), 2);
    const o = await prisma.purchaseOrder.create({
      data: {
        organizationId: orgId,
        supplierId: forn.id,
        createdByName: actor.name.slice(0, 120),
        status: "aberto",
        total,
        paymentTerm: forn.prazo > 0 ? `${forn.prazo} dias` : "",
        expectedDate: forn.lead > 0 ? new Date(Date.now() + forn.lead * 864e5) : null,
        note: `Gerado pela reposição inteligente por ${actor.name}`.slice(0, 200),
        items: { create: itens },
      },
    });
    const estado = await aplicarPolitica(orgId, o.id);
    pedidos.push({ id: o.id, fornecedor: forn.name, total, estado });
  }

  let solicitacao: { id: string; itens: number } | null = null;
  if (semFornecedor.length) {
    const { createRequisition } = await import("./requisitions");
    const r = await createRequisition(orgId, actor, {
      priority: "alta",
      note: "Reposição de estoque: produtos sem fornecedor vinculado — escolher de quem comprar.",
      items: semFornecedor.map((i) => ({
        productId: i.productId,
        name: i.name,
        quantity: i.quantity,
        estimatedUnitCost: i.estimatedUnitCost,
        justification: "Abaixo do estoque mínimo / da cobertura de demanda",
      })),
    });
    if (r.ok && r.id) solicitacao = { id: r.id, itens: semFornecedor.length };
  }
  return { ok: true, pedidos, solicitacao };
}
