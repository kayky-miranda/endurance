"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requirePermission, sessionHasPermission, type SessionPayload } from "@/lib/auth";
import { CustomerSchema, firstError } from "@/lib/validation";
import { logActivity } from "@/lib/endurance/activity-log";
import { money } from "@/lib/endurance/money";
import { normalizarDocConsumidor } from "@/lib/endurance/fiscal-emission-rules";
import type { QuoteAction } from "@/lib/endurance/quote-rules";
import {
  converterEmPedido,
  criarOrcamento,
  duplicarOrcamento,
  editarOrcamento,
  mudarSituacao,
  type AtorComercial,
  type OrcamentoInput,
} from "@/lib/endurance/sales-quotes";
import { cancelarPedidoVenda, faturarPedido, type FaturarInput } from "@/lib/endurance/sales-orders";

// Ações do Comercial (D71). Aqui ficam permissão, trilha e revalidação; as
// regras moram nos serviços.

const ator = (s: SessionPayload): AtorComercial => ({
  org: s.org,
  sub: s.sub,
  name: s.name,
  veTudo: sessionHasPermission(s, "sales.view_all"),
});
const rev = (slug: string) => {
  for (const m of ["orcamentos", "pedidos_venda"]) revalidatePath(`/espaco/${slug}/m/${m}`, "layout");
};

export async function salvarOrcamentoAction(id: string | null, input: OrcamentoInput) {
  const gate = await requirePermission("quotes.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = id ? await editarOrcamento(ator(s), id, input) : await criarOrcamento(ator(s), input);
  if (r.ok) {
    await logActivity(s, id ? "quote.update" : "quote.create", id ? "Editou um orçamento" : "Criou um orçamento", r.id);
    rev(s.slug);
  }
  return r;
}

export async function situacaoOrcamentoAction(id: string, acao: QuoteAction, motivo = "") {
  const gate = await requirePermission("quotes.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await mudarSituacao(ator(s), id, acao, motivo);
  if (r.ok) {
    await logActivity(s, "quote.status", `Orçamento: ${r.status}`, id);
    rev(s.slug);
  }
  return r;
}

export async function duplicarOrcamentoAction(id: string) {
  const gate = await requirePermission("quotes.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await duplicarOrcamento(ator(s), id);
  if (r.ok) {
    await logActivity(s, "quote.create", `Duplicou um orçamento: ${r.number}`, r.id);
    rev(s.slug);
  }
  return r;
}

export async function converterOrcamentoAction(id: string) {
  const gate = await requirePermission("quotes.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await converterEmPedido(ator(s), id);
  if (r.ok && !r.jaConvertido) {
    await logActivity(s, "quote.convert", `Converteu o orçamento no pedido ${r.number}`, r.orderId);
    rev(s.slug);
  }
  return r;
}

export async function faturarPedidoAction(id: string, input: FaturarInput) {
  const gate = await requirePermission("quotes.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  // Faturar é vender: mexe em caixa e estoque.
  if (!sessionHasPermission(s, "pdv.sell"))
    return { ok: false as const, error: "Faturar exige a permissão de realizar vendas." };
  const r = await faturarPedido(ator(s), id, input);
  if (r.ok) {
    await logActivity(s, "sales_order.invoice", "Faturou um pedido de venda", id);
    rev(s.slug);
    for (const m of ["caixa", "estoque", "financeiro", "produtos"]) revalidatePath(`/espaco/${s.slug}/m/${m}`);
  }
  return r;
}

export async function cancelarPedidoAction(id: string, motivo: string) {
  const gate = await requirePermission("quotes.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await cancelarPedidoVenda(ator(s), id, motivo);
  if (r.ok) {
    await logActivity(s, "sales_order.cancel", `Cancelou um pedido de venda: ${motivo.slice(0, 80)}`, id);
    rev(s.slug);
  }
  return r;
}

// ---- Busca do cadastro ----------------------------------------------------

export interface ClienteOp {
  id: string;
  name: string;
  document: string;
  phone: string;
  email: string;
}
export interface ProdutoOp {
  id: string;
  name: string;
  sku: string;
  price: number;
  stock: number;
}

export async function buscarClientesAction(q: string): Promise<ClienteOp[]> {
  const gate = await requirePermission("quotes.manage");
  if (!gate.ok) return [];
  const t = String(q ?? "").trim().slice(0, 80);
  const d = t.replace(/\D/g, "");
  return prisma.customer.findMany({
    where: {
      organizationId: gate.session.org,
      ...(t
        ? {
            OR: [
              { name: { contains: t, mode: "insensitive" } },
              { document: { contains: t } },
              ...(d.length >= 3 ? [{ document: { contains: d } }, { phone: { contains: d } }] : []),
            ],
          }
        : {}),
    },
    select: { id: true, name: true, document: true, phone: true, email: true },
    orderBy: { name: "asc" },
    take: 12,
  });
}

export async function buscarProdutosAction(q: string): Promise<ProdutoOp[]> {
  const gate = await requirePermission("quotes.manage");
  if (!gate.ok) return [];
  const t = String(q ?? "").trim().slice(0, 80);
  const l = await prisma.product.findMany({
    where: {
      organizationId: gate.session.org,
      ...(t
        ? { OR: [{ name: { contains: t, mode: "insensitive" } }, { sku: { contains: t, mode: "insensitive" } }, { barcode: t }] }
        : {}),
    },
    select: { id: true, name: true, sku: true, price: true, stock: true },
    orderBy: { name: "asc" },
    take: 12,
  });
  return l.map((p) => ({ ...p, price: money(p.price) }));
}

/** Cadastro rápido. Documento já cadastrado devolve o cliente que existe. */
export async function clienteRapidoAction(input: {
  name: string;
  document: string;
  phone: string;
  email: string;
}): Promise<{ ok: true; cliente: ClienteOp; jaExistia: boolean } | { ok: false; error: string }> {
  const gate = await requirePermission("customers.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const v = CustomerSchema.safeParse(input);
  if (!v.success) return { ok: false, error: firstError(v.error) };
  const doc = normalizarDocConsumidor(v.data.document);
  if (!doc.ok) return { ok: false, error: doc.error };
  const sel = { id: true, name: true, document: true, phone: true, email: true } as const;
  if (doc.doc) {
    const d = doc.doc;
    const mask =
      d.length === 14
        ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")
        : d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
    const existe = await prisma.customer.findFirst({
      where: { organizationId: s.org, document: { in: [d, mask] } },
      select: sel,
    });
    if (existe) return { ok: true, cliente: existe, jaExistia: true };
  }
  const c = await prisma.customer.create({ data: { organizationId: s.org, ...v.data }, select: sel });
  await logActivity(s, "customer.create", `Cadastrou o cliente ${c.name} pelo orçamento`, c.id);
  revalidatePath(`/espaco/${s.slug}/m/crm`);
  return { ok: true, cliente: c, jaExistia: false };
}
