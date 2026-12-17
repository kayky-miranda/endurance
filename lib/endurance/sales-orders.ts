import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma, orgTx } from "@/lib/db";
import { money } from "./money";
import { PAGE_SIZE, clampPage, pageMeta } from "./pagination";
import { cents, diaBrasilia, parcelasDaCondicao, type Parcela } from "./quote-rules";
import { PedidoIndisponivelError, registrarVenda } from "./sale-service";
import {
  escopoComercial,
  historicoComercial,
  intervalo,
  registrarEvento,
  type AtorComercial,
  type FiltrosOrcamento,
} from "./sales-quotes";

// ---------------------------------------------------------------------------
// PEDIDO DE VENDA (D71). Nasce de um orçamento aprovado. Faturar chama o MESMO
// registro de venda do PDV — estoque, caixa, financeiro e nota seguem um
// caminho só. A diferença é o preço: vale o negociado, não o do cadastro.
// ---------------------------------------------------------------------------

type Falha = { ok: false; error: string };
export const ORDER_LABEL: Record<string, string> = {
  aberto: "Aberto",
  faturado: "Faturado",
  cancelado: "Cancelado",
};

export async function listarPedidosVenda(a: AtorComercial, f: FiltrosOrcamento = {}) {
  const q = (f.q ?? "").trim();
  const qd = q.replace(/\D/g, "");
  const quando = intervalo(f.de, f.ate);
  const semStatus: Prisma.SalesOrderWhereInput = {
    ...escopoComercial(a),
    ...(a.veTudo && f.vendedor ? { sellerId: f.vendedor } : {}),
    ...(quando ? { createdAt: quando } : {}),
    ...(q
      ? {
          OR: [
            { number: { contains: q, mode: "insensitive" } },
            { quote: { number: { contains: q, mode: "insensitive" } } },
            { customerName: { contains: q, mode: "insensitive" } },
            { customerDoc: { contains: q } },
            ...(qd.length >= 3 ? [{ customerDoc: { contains: qd } }] : []),
          ],
        }
      : {}),
  };
  const where = {
    AND: [semStatus, f.status && Object.hasOwn(ORDER_LABEL, f.status) ? { status: f.status } : {}],
  };
  const campo = (["number", "customerName", "createdAt", "total"] as const).find((c) => c === f.ord) ?? "createdAt";
  const [total, grupos] = await Promise.all([
    prisma.salesOrder.count({ where }),
    prisma.salesOrder.groupBy({ by: ["status"], where: semStatus, _count: true, _sum: { total: true } }),
  ]);
  const page = clampPage(f.pagina, total);
  const rows = await prisma.salesOrder.findMany({
    where,
    orderBy: [{ [campo]: f.dir === "asc" ? "asc" : "desc" }, { id: "desc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: { _count: { select: { items: true } }, quote: { select: { id: true, number: true } } },
  });
  const g = (s: string) => grupos.find((x) => x.status === s);
  return {
    meta: pageMeta(page, total),
    porStatus: Object.fromEntries(
      Object.keys(ORDER_LABEL).map((s) => [s, { n: g(s)?._count ?? 0, valor: money(g(s)?._sum.total) }]),
    ) as Record<string, { n: number; valor: number }>,
    rows: rows.map((o) => ({
      id: o.id,
      number: o.number,
      status: o.status,
      cliente: o.customerName,
      doc: o.customerDoc,
      vendedor: o.sellerName,
      criado: o.createdAt.toISOString(),
      itens: o._count.items,
      total: money(o.total),
      orcamento: o.quote,
      saleId: o.saleId,
    })),
  };
}

export async function detalhePedidoVenda(a: AtorComercial, id: string) {
  const o = await prisma.salesOrder.findFirst({
    where: { id, ...escopoComercial(a) },
    include: { items: { orderBy: { position: "asc" } }, quote: { select: { id: true, number: true } } },
  });
  if (!o) return null;
  const ids = o.items.map((i) => i.productId).filter((x): x is string => Boolean(x));
  const saldos = ids.length
    ? await prisma.product.findMany({ where: { organizationId: a.org, id: { in: ids } }, select: { id: true, stock: true } })
    : [];
  const saldo = new Map(saldos.map((p) => [p.id, p.stock]));
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    cliente: { id: o.customerId, nome: o.customerName, doc: o.customerDoc, fone: o.customerPhone, email: o.customerEmail },
    vendedor: o.sellerName,
    criado: o.createdAt.toISOString(),
    faturado: o.invoicedAt?.toISOString() ?? null,
    subtotal: money(o.subtotal),
    desconto: money(o.discount),
    total: money(o.total),
    paymentTerm: o.paymentTerm,
    deliveryTerm: o.deliveryTerm,
    note: o.note,
    motivo: o.cancelReason,
    orcamento: o.quote,
    saleId: o.saleId,
    parcelas: parcelasDaCondicao(o.paymentTerm, cents(money(o.total))),
    itens: o.items.map((x) => ({
      id: x.id,
      productId: x.productId,
      code: x.code,
      name: x.name,
      unit: x.unit,
      quantity: x.quantity,
      unitPrice: money(x.unitPrice),
      discount: money(x.discount),
      total: money(x.total),
      /** Saldo total do produto; null = serviço ou produto excluído. */
      estoque: x.productId ? (saldo.get(x.productId) ?? null) : null,
    })),
    historico: await historicoComercial(a.org, o.id),
  };
}
export type PedidoVendaDetalhe = NonNullable<Awaited<ReturnType<typeof detalhePedidoVenda>>>;

export interface FaturarInput {
  /** Recebido no ato (pode ser zero, se tudo for a prazo). */
  agora: { method: "dinheiro" | "credito" | "debito"; amount: number } | null;
  /** O que fica a prazo, com vencimentos. */
  parcelas: Parcela[];
}

export async function faturarPedido(
  a: AtorComercial,
  id: string,
  i: FaturarInput,
): Promise<{ ok: true; saleId: string; avisos: string[] } | (Falha & { code?: string })> {
  const o = await prisma.salesOrder.findFirst({
    where: { id, ...escopoComercial(a) },
    include: { items: { orderBy: { position: "asc" } } },
  });
  if (!o) return { ok: false, error: "Pedido não encontrado." };
  if (o.status === "faturado" && o.saleId) return { ok: true, saleId: o.saleId, avisos: ["Este pedido já estava faturado."] };
  if (o.status !== "aberto") return { ok: false, error: "Só pedido aberto pode ser faturado." };

  const totalC = cents(money(o.total));
  const agoraC = i.agora ? cents(i.agora.amount) : 0;
  if (agoraC < 0 || (agoraC > 0 && !["dinheiro", "credito", "debito"].includes(i.agora!.method)))
    return { ok: false, error: "Forma de pagamento inválida." };
  const hoje = diaBrasilia(new Date());
  const parcelas = (Array.isArray(i.parcelas) ? i.parcelas : []).filter((p) => cents(p.valor) !== 0);
  if (parcelas.length > 24) return { ok: false, error: "No máximo 24 parcelas." };
  for (const p of parcelas) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.venc ?? "") || !Number.isFinite(Date.parse(p.venc)))
      return { ok: false, error: "Vencimento de parcela inválido." };
    if (p.venc < hoje) return { ok: false, error: "Há parcela com vencimento no passado." };
    if (!(cents(p.valor) > 0)) return { ok: false, error: "Valor de parcela inválido." };
  }
  const prazoC = parcelas.reduce((s, p) => s + cents(p.valor), 0);
  if (agoraC + prazoC !== totalC) {
    const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    return { ok: false, error: `Recebido + parcelas somam ${brl(agoraC + prazoC)}; o pedido é de ${brl(totalC)}.` };
  }

  const servicos = o.items.filter((x) => !x.productId).length;
  const r = await registrarVenda(
    { org: a.org, sub: a.sub, name: a.name },
    { token: `pedido-${o.id}-${o.billingAttempt}`, items: [], customerId: o.customerId, discount: money(o.discount) },
    {
      linhas: o.items.map((x) => ({ productId: x.productId, name: x.name, qty: x.quantity, unitPrice: money(x.unitPrice) })),
      payments: [
        ...(agoraC > 0 ? [{ method: i.agora!.method, amount: agoraC / 100 }] : []),
        ...(prazoC > 0 ? [{ method: "prazo", amount: prazoC / 100, parcelas }] : []),
      ],
      naTransacao: async (tx, saleId) => {
        const m = await tx.salesOrder.updateMany({
          where: { id: o.id, organizationId: a.org, status: "aberto" },
          data: { status: "faturado", saleId, invoicedAt: new Date() },
        });
        if (!m.count) throw new PedidoIndisponivelError();
        await registrarEvento(tx, a.org, o.id, "faturado", `Venda #${saleId.slice(-6).toUpperCase()}`, a.name);
      },
    },
  );
  if (!r.ok) return r;
  return {
    ok: true,
    saleId: r.saleId,
    avisos: servicos
      ? ["O pedido tem serviço: a nota de produto (NFC-e/NF-e) não é emitida para esta venda. Serviço usa NFS-e, que o sistema ainda não emite."]
      : [],
  };
}

export async function cancelarPedidoVenda(a: AtorComercial, id: string, motivo: string): Promise<{ ok: true } | Falha> {
  const m = (motivo ?? "").trim().slice(0, 300);
  if (m.length < 5) return { ok: false, error: "Informe o motivo do cancelamento." };
  return orgTx(a.org, async (tx) => {
    const r = await tx.salesOrder.updateMany({
      where: { id, ...escopoComercial(a), status: "aberto" },
      data: { status: "cancelado", canceledAt: new Date(), cancelReason: m },
    });
    if (!r.count)
      return { ok: false as const, error: "Só pedido aberto pode ser cancelado. Se já foi faturado, cancele a venda no histórico do caixa." };
    await registrarEvento(tx, a.org, id, "cancelado", m, a.name);
    return { ok: true as const };
  });
}
