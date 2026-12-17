import "server-only";
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma, orgTx, type Tx } from "@/lib/db";
import { money } from "./money";
import { PAGE_SIZE, clampPage, pageMeta } from "./pagination";
import {
  ACOES,
  QUOTE_LABEL,
  acoesPossiveis,
  calcularOrcamento,
  diaBrasilia,
  situacaoOrcamento,
  type QuoteAction,
  type QuoteStatus,
} from "./quote-rules";

// ---------------------------------------------------------------------------
// ORÇAMENTO AO CLIENTE (D71). Vender, não comprar: nada aqui toca em
// Quotation/PurchaseOrder. Não mexe em estoque nem financeiro — isso só
// acontece quando o pedido de venda é faturado (sales-orders.ts).
//
// Toda mudança de situação é condicional (updateMany com a situação de
// origem): dois cliques, ou duas pessoas, não aplicam a mesma ação duas vezes.
// ---------------------------------------------------------------------------

export interface AtorComercial {
  org: string;
  sub: string;
  name: string;
  /** Sem isto, a pessoa só vê o que ela mesma fez (mesma regra das vendas). */
  veTudo: boolean;
}

type Falha = { ok: false; error: string };
const txt = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const reais = (c: number) => c / 100;

export const escopoComercial = (a: AtorComercial) => ({
  organizationId: a.org,
  ...(a.veTudo ? {} : { sellerId: a.sub }),
});

export async function registrarEvento(
  tx: Tx | typeof prisma,
  org: string,
  refId: string,
  action: string,
  detail: string,
  actorName: string,
) {
  await tx.salesEvent.create({
    data: { organizationId: org, refId, action, detail: detail.slice(0, 300), actorName: actorName.slice(0, 120) },
  });
}

export async function historicoComercial(org: string, refId: string) {
  const l = await prisma.salesEvent.findMany({
    where: { organizationId: org, refId },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return l.map((e) => ({ acao: e.action, detalhe: e.detail, por: e.actorName, em: e.createdAt.toISOString() }));
}

// ---- Criar / editar -------------------------------------------------------

export interface ItemOrcamentoInput {
  productId?: string | null;
  name: string;
  unit?: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

export interface OrcamentoInput {
  customerId: string;
  /** AAAA-MM-DD */
  validUntil: string;
  itens: ItemOrcamentoInput[];
  discountType?: string;
  discountInput?: number;
  taxesIncluded?: number;
  paymentTerm?: string;
  deliveryTerm?: string;
  note?: string;
}

const LIMITE = 9_999_999;

async function preparar(org: string, i: OrcamentoInput) {
  const erro = (error: string): Falha => ({ ok: false, error });
  const cliente = i.customerId
    ? await prisma.customer.findFirst({ where: { id: i.customerId, organizationId: org } })
    : null;
  if (!cliente) return erro("Escolha o cliente.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.validUntil ?? "") || !Number.isFinite(Date.parse(i.validUntil)))
    return erro("Data de validade inválida.");
  if (i.validUntil < diaBrasilia(new Date())) return erro("A validade não pode ser uma data passada.");

  const itens = Array.isArray(i.itens) ? i.itens : [];
  if (!itens.length) return erro("Adicione ao menos um item.");
  if (itens.length > 200) return erro("O orçamento aceita até 200 itens.");
  for (const it of itens) {
    const q = Number(it.quantity);
    const p = Number(it.unitPrice);
    const d = Number(it.discount ?? 0);
    if (!Number.isInteger(q) || q <= 0 || q > 100_000) return erro("Quantidade inválida: use números inteiros a partir de 1.");
    if (!Number.isFinite(p) || p < 0 || p > LIMITE) return erro("Valor unitário inválido.");
    if (!Number.isFinite(d) || d < 0) return erro("Desconto do item inválido.");
    if (Math.round(d * 100) > q * Math.round(p * 100)) return erro(`O desconto de "${txt(it.name, 60)}" passa do valor do item.`);
  }
  const ids = [...new Set(itens.map((x) => x.productId).filter((x): x is string => Boolean(x)))];
  const produtos = ids.length
    ? await prisma.product.findMany({
        where: { organizationId: org, id: { in: ids } },
        select: { id: true, name: true, sku: true, barcode: true },
      })
    : [];
  const porId = new Map(produtos.map((p) => [p.id, p]));
  if (ids.some((id) => !porId.has(id))) return erro("Produto não encontrado no seu espaço.");
  if (itens.some((x) => !x.productId && !txt(x.name, 120))) return erro("Descreva o serviço.");

  const tipo = i.discountType === "percentual" ? "percentual" : "valor";
  const valor = Number(i.discountInput ?? 0);
  if (!Number.isFinite(valor) || valor < 0 || (tipo === "percentual" && valor > 100)) return erro("Desconto geral inválido.");
  const t = calcularOrcamento(itens, { tipo, valor });
  if (tipo === "valor" && Math.round(valor * 100) > t.subtotalC - t.itemsDiscountC)
    return erro("O desconto geral passa do valor do orçamento.");
  if (t.totalC <= 0) return erro("O total do orçamento precisa ser maior que zero.");
  if (reais(t.subtotalC) > LIMITE) return erro("Valor acima do limite do sistema.");
  const impostos = Number(i.taxesIncluded ?? 0);
  if (!Number.isFinite(impostos) || impostos < 0 || Math.round(impostos * 100) > t.totalC)
    return erro("Impostos incluídos não podem passar do total.");

  return {
    ok: true as const,
    cabecalho: {
      customerId: cliente.id,
      customerName: cliente.name.slice(0, 120),
      customerDoc: cliente.document,
      customerPhone: cliente.phone,
      customerEmail: cliente.email,
      validUntil: new Date(`${i.validUntil}T12:00:00-03:00`),
      subtotal: reais(t.subtotalC),
      itemsDiscount: reais(t.itemsDiscountC),
      discountType: tipo,
      discountInput: valor,
      discount: reais(t.discountC),
      total: reais(t.totalC),
      taxesIncluded: impostos,
      paymentTerm: txt(i.paymentTerm, 120),
      deliveryTerm: txt(i.deliveryTerm, 120),
      note: txt(i.note, 1000),
    },
    itens: itens.map((it, k) => {
      const p = it.productId ? porId.get(it.productId)! : null;
      return {
        organizationId: org,
        position: k,
        productId: p?.id ?? null,
        // Código e nome do produto saem do CADASTRO, não da tela.
        code: p ? p.sku || p.barcode : "",
        name: p ? p.name.slice(0, 160) : txt(it.name, 160),
        unit: txt(it.unit, 6).toUpperCase() || (p ? "UN" : "SV"),
        quantity: Number(it.quantity),
        unitPrice: Math.round(Number(it.unitPrice) * 100) / 100,
        discount: Math.round(Number(it.discount ?? 0) * 100) / 100,
        total: reais(t.linhasC[k]),
      };
    }),
  };
}

/** Numeração por empresa. O índice único decide corridas; aqui só se repete. */
export async function comNumero<T>(
  prefixo: string,
  contar: () => Promise<number>,
  criar: (numero: string) => Promise<T>,
): Promise<T> {
  for (let k = 0; ; k++) {
    const numero = `${prefixo}-${String((await contar()) + 1 + Math.max(0, k - 3)).padStart(5, "0")}`;
    try {
      return await criar(numero);
    } catch (e) {
      // Não dá para conferir QUAL índice colidiu: com RLS, o Postgres esconde a
      // coluna. Aqui só o número pode colidir (o resto é condicional).
      if ((e as { code?: string }).code === "P2002" && k < 12) continue;
      throw e;
    }
  }
}

export async function criarOrcamento(a: AtorComercial, i: OrcamentoInput): Promise<{ ok: true; id: string; number: string } | Falha> {
  const p = await preparar(a.org, i);
  if (!p.ok) return p;
  return comNumero(
    "ORC",
    () => prisma.salesQuote.count({ where: { organizationId: a.org } }),
    (number) =>
      orgTx(a.org, async (tx) => {
        const q = await tx.salesQuote.create({
          data: { organizationId: a.org, number, sellerId: a.sub, sellerName: a.name.slice(0, 120), ...p.cabecalho },
        });
        await tx.salesQuoteItem.createMany({ data: p.itens.map((x) => ({ ...x, quoteId: q.id })) });
        await registrarEvento(tx, a.org, q.id, "criado", `Orçamento ${number} criado`, a.name);
        return { ok: true as const, id: q.id, number };
      }),
  );
}

export async function editarOrcamento(a: AtorComercial, id: string, i: OrcamentoInput): Promise<{ ok: true; id: string } | Falha> {
  const p = await preparar(a.org, i);
  if (!p.ok) return p;
  return orgTx(a.org, async (tx) => {
    const r = await tx.salesQuote.updateMany({
      where: { id, ...escopoComercial(a), status: "rascunho" },
      data: p.cabecalho,
    });
    if (!r.count) return { ok: false as const, error: "Só dá para editar orçamento em rascunho. Reabra-o ou duplique." };
    await tx.salesQuoteItem.deleteMany({ where: { quoteId: id, organizationId: a.org } });
    await tx.salesQuoteItem.createMany({ data: p.itens.map((x) => ({ ...x, quoteId: id })) });
    await registrarEvento(tx, a.org, id, "editado", `Total: R$ ${p.cabecalho.total.toFixed(2).replace(".", ",")}`, a.name);
    return { ok: true as const, id };
  });
}

/** Cópia em rascunho, com cliente e itens; validade conta de novo a partir de hoje. */
export async function duplicarOrcamento(a: AtorComercial, id: string): Promise<{ ok: true; id: string; number: string } | Falha> {
  const q = await prisma.salesQuote.findFirst({ where: { id, ...escopoComercial(a) }, include: { items: { orderBy: { position: "asc" } } } });
  if (!q) return { ok: false, error: "Orçamento não encontrado." };
  const dias = Math.max(1, Math.min(365, Math.round((q.validUntil.getTime() - q.issuedAt.getTime()) / 864e5)));
  const r = await criarOrcamento(a, {
    customerId: q.customerId,
    validUntil: diaBrasilia(new Date(Date.now() + dias * 864e5)),
    discountType: q.discountType,
    discountInput: Number(q.discountInput),
    taxesIncluded: money(q.taxesIncluded),
    paymentTerm: q.paymentTerm,
    deliveryTerm: q.deliveryTerm,
    note: q.note,
    itens: q.items.map((x) => ({
      productId: x.productId,
      name: x.name,
      unit: x.unit,
      quantity: x.quantity,
      unitPrice: money(x.unitPrice),
      discount: money(x.discount),
    })),
  });
  if (r.ok) await registrarEvento(prisma, a.org, r.id, "duplicado", `Cópia do ${q.number}`, a.name);
  return r;
}

// ---- Situação -------------------------------------------------------------

export async function mudarSituacao(
  a: AtorComercial,
  id: string,
  acao: QuoteAction,
  motivo = "",
): Promise<{ ok: true; status: QuoteStatus } | Falha> {
  const regra = Object.hasOwn(ACOES, acao) ? ACOES[acao] : null;
  if (!regra) return { ok: false, error: "Ação inválida." };
  const q = await prisma.salesQuote.findFirst({ where: { id, ...escopoComercial(a) } });
  if (!q) return { ok: false, error: "Orçamento não encontrado." };
  const atual = situacaoOrcamento(q.status, q.validUntil);
  if (!regra.de.includes(atual))
    return {
      ok: false,
      error:
        atual === "expirado"
          ? "O orçamento venceu. Reabra para renovar a validade antes de aprovar."
          : `Não dá para fazer isso com o orçamento "${QUOTE_LABEL[atual]}".`,
    };
  if (acao === "enviar" && diaBrasilia(q.validUntil) < diaBrasilia(new Date()))
    return { ok: false, error: "A validade já passou. Edite a data antes de enviar." };
  const m = txt(motivo, 300);
  if (acao === "cancelar" && m.length < 5) return { ok: false, error: "Informe o motivo do cancelamento." };

  const agora = new Date();
  const feito = await orgTx(a.org, async (tx) => {
    const r = await tx.salesQuote.updateMany({
      // Situação GRAVADA: "expirado" é calculado sobre enviado/aguardando.
      where: { id, organizationId: a.org, status: q.status },
      data: {
        status: regra.para,
        ...(acao === "enviar" ? { sentAt: agora, shareToken: q.shareToken ?? randomBytes(24).toString("base64url") } : {}),
        ...(acao === "aprovar" || acao === "recusar" ? { decidedAt: agora } : {}),
        ...(acao === "recusar" ? { rejectReason: m } : {}),
        // Reabrir ou cancelar tira o link do ar: o cliente não pode ver um
        // valor que está sendo refeito.
        ...(acao === "reabrir" || acao === "cancelar" ? { shareToken: null, decidedAt: null } : {}),
        ...(acao === "reabrir" ? { rejectReason: "" } : {}),
      },
    });
    if (!r.count) return false;
    await registrarEvento(tx, a.org, id, regra.para, [regra.label, m].filter(Boolean).join(": "), a.name);
    return true;
  });
  return feito
    ? { ok: true, status: regra.para }
    : { ok: false, error: "O orçamento mudou enquanto você olhava. Recarregue a página." };
}

// ---- Converter em pedido de venda ----------------------------------------

/** Aprovado → pedido de venda, sem redigitar nada. Idempotente por orçamento. */
export async function converterEmPedido(
  a: AtorComercial,
  id: string,
): Promise<{ ok: true; orderId: string; number: string; jaConvertido: boolean } | Falha> {
  const q = await prisma.salesQuote.findFirst({
    where: { id, ...escopoComercial(a) },
    include: { items: { orderBy: { position: "asc" } }, order: { select: { id: true, number: true } } },
  });
  if (!q) return { ok: false, error: "Orçamento não encontrado." };
  if (q.order) return { ok: true, orderId: q.order.id, number: q.order.number, jaConvertido: true };
  if (q.status !== "aprovado") return { ok: false, error: "Só orçamento aprovado vira pedido de venda." };

  try {
    return await comNumero(
      "PV",
      () => prisma.salesOrder.count({ where: { organizationId: a.org } }),
      (number) =>
        orgTx(a.org, async (tx) => {
          const r = await tx.salesQuote.updateMany({
            where: { id, organizationId: a.org, status: "aprovado" },
            data: { status: "convertido" },
          });
          if (!r.count) throw new JaConvertido();
          const o = await tx.salesOrder.create({
            data: {
              organizationId: a.org,
              number,
              quoteId: q.id,
              customerId: q.customerId,
              customerName: q.customerName,
              customerDoc: q.customerDoc,
              customerPhone: q.customerPhone,
              customerEmail: q.customerEmail,
              sellerId: q.sellerId,
              sellerName: q.sellerName,
              subtotal: q.subtotal,
              discount: money(q.itemsDiscount) + money(q.discount),
              total: q.total,
              paymentTerm: q.paymentTerm,
              deliveryTerm: q.deliveryTerm,
              note: q.note,
            },
          });
          await tx.salesOrderItem.createMany({
            data: q.items.map((x) => ({
              organizationId: a.org,
              orderId: o.id,
              position: x.position,
              productId: x.productId,
              code: x.code,
              name: x.name,
              unit: x.unit,
              quantity: x.quantity,
              unitPrice: x.unitPrice,
              discount: x.discount,
              total: x.total,
            })),
          });
          await registrarEvento(tx, a.org, q.id, "convertido", `Virou o pedido de venda ${number}`, a.name);
          await registrarEvento(tx, a.org, o.id, "criado", `Gerado do orçamento ${q.number}`, a.name);
          return { ok: true as const, orderId: o.id, number, jaConvertido: false };
        }),
    );
  } catch (e) {
    if (!(e instanceof JaConvertido)) throw e;
    const o = await prisma.salesOrder.findFirst({ where: { organizationId: a.org, quoteId: id }, select: { id: true, number: true } });
    return o
      ? { ok: true, orderId: o.id, number: o.number, jaConvertido: true }
      : { ok: false, error: "O orçamento mudou de situação. Recarregue a página." };
  }
}
class JaConvertido extends Error {}

// ---- Leitura --------------------------------------------------------------

export interface FiltrosOrcamento {
  q?: string;
  status?: string;
  de?: string;
  ate?: string;
  vendedor?: string;
  ord?: string;
  dir?: string;
  pagina?: number;
}

const data = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
export function intervalo(de?: string, ate?: string) {
  const a = data(de);
  const b = data(ate);
  if (!a && !b) return undefined;
  return {
    ...(a ? { gte: new Date(`${a}T00:00:00-03:00`) } : {}),
    ...(b ? { lt: new Date(new Date(`${b}T00:00:00-03:00`).getTime() + 864e5) } : {}),
  };
}

/** "Expirado" é calculado; aqui a mesma regra vira filtro do banco. */
function whereStatus(status: string | undefined): Prisma.SalesQuoteWhereInput {
  const hoje = new Date(`${diaBrasilia(new Date())}T00:00:00-03:00`);
  if (status === "expirado") return { status: { in: ["enviado", "aguardando"] }, validUntil: { lt: hoje } };
  if (status === "enviado" || status === "aguardando") return { status, validUntil: { gte: hoje } };
  return status && Object.hasOwn(QUOTE_LABEL, status) ? { status } : {};
}

function baseWhere(a: AtorComercial, f: FiltrosOrcamento): Prisma.SalesQuoteWhereInput {
  const q = (f.q ?? "").trim();
  const qd = q.replace(/\D/g, "");
  const quando = intervalo(f.de, f.ate);
  return {
    ...escopoComercial(a),
    ...(a.veTudo && f.vendedor ? { sellerId: f.vendedor } : {}),
    ...(quando ? { issuedAt: quando } : {}),
    ...(q
      ? {
          OR: [
            { number: { contains: q, mode: "insensitive" } },
            { customerName: { contains: q, mode: "insensitive" } },
            { customerDoc: { contains: q } },
            ...(qd.length >= 3 ? [{ customerDoc: { contains: qd } }] : []),
            { items: { some: { name: { contains: q, mode: "insensitive" } } } },
          ],
        }
      : {}),
  };
}

const ORDENS = ["number", "customerName", "issuedAt", "validUntil", "total"] as const;

export async function listarOrcamentos(a: AtorComercial, f: FiltrosOrcamento = {}) {
  const semStatus = baseWhere(a, f);
  const where = { AND: [semStatus, whereStatus(f.status)] };
  const campo = ORDENS.find((o) => o === f.ord) ?? "issuedAt";
  const dir = f.dir === "asc" ? ("asc" as const) : ("desc" as const);
  const [total, contagens] = await Promise.all([
    prisma.salesQuote.count({ where }),
    Promise.all(
      (Object.keys(QUOTE_LABEL) as QuoteStatus[]).map(
        async (s) => [s, await prisma.salesQuote.count({ where: { AND: [semStatus, whereStatus(s)] } })] as const,
      ),
    ),
  ]);
  const page = clampPage(f.pagina, total);
  const rows = await prisma.salesQuote.findMany({
    where,
    orderBy: [{ [campo]: dir }, { id: "desc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: { _count: { select: { items: true } }, order: { select: { id: true, number: true } } },
  });
  return {
    meta: pageMeta(page, total),
    porStatus: Object.fromEntries(contagens) as Record<QuoteStatus, number>,
    rows: rows.map((q) => {
      const status = situacaoOrcamento(q.status, q.validUntil);
      return {
        id: q.id,
        number: q.number,
        status,
        cliente: q.customerName,
        doc: q.customerDoc,
        vendedor: q.sellerName,
        emissao: q.issuedAt.toISOString(),
        validade: q.validUntil.toISOString(),
        itens: q._count.items,
        total: money(q.total),
        pedido: q.order,
      };
    }),
  };
}

export async function detalheOrcamento(a: AtorComercial, id: string) {
  const q = await prisma.salesQuote.findFirst({
    where: { id, ...escopoComercial(a) },
    include: { items: { orderBy: { position: "asc" } }, order: { select: { id: true, number: true, status: true } } },
  });
  if (!q) return null;
  const status = situacaoOrcamento(q.status, q.validUntil);
  return {
    id: q.id,
    number: q.number,
    status,
    acoes: acoesPossiveis(status),
    cliente: { id: q.customerId, nome: q.customerName, doc: q.customerDoc, fone: q.customerPhone, email: q.customerEmail },
    vendedor: q.sellerName,
    emissao: q.issuedAt.toISOString(),
    validade: diaBrasilia(q.validUntil),
    subtotal: money(q.subtotal),
    descontoItens: money(q.itemsDiscount),
    discountType: q.discountType,
    discountInput: Number(q.discountInput),
    desconto: money(q.discount),
    total: money(q.total),
    impostos: money(q.taxesIncluded),
    paymentTerm: q.paymentTerm,
    deliveryTerm: q.deliveryTerm,
    note: q.note,
    motivoRecusa: q.rejectReason,
    shareToken: q.shareToken,
    pedido: q.order,
    itens: q.items.map((x) => ({
      productId: x.productId,
      code: x.code,
      name: x.name,
      unit: x.unit,
      quantity: x.quantity,
      unitPrice: money(x.unitPrice),
      discount: money(x.discount),
      total: money(x.total),
    })),
    historico: await historicoComercial(a.org, q.id),
  };
}
export type OrcamentoDetalhe = NonNullable<Awaited<ReturnType<typeof detalheOrcamento>>>;

// ---- Indicadores ----------------------------------------------------------

const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/**
 * "Emitido" = saiu do rascunho e não foi cancelado. A conversão compara os
 * mesmos orçamentos: dos emitidos no período, quantos viraram pedido (pedido
 * cancelado não conta).
 */
export async function indicadoresOrcamento(a: AtorComercial, f: FiltrosOrcamento = {}) {
  const base = baseWhere(a, f);
  const emitidos = { AND: [base, { status: { notIn: ["rascunho", "cancelado"] } }] };
  const convertidos = { AND: [base, { status: "convertido", order: { status: { not: "cancelado" } } }] };
  const agora = new Date();
  const [y, m] = diaBrasilia(agora).split("-").map(Number);
  const inicio = (k: number) => new Date(Date.UTC(y, m - 1 - k, 1, 3));
  const meses = [5, 4, 3, 2, 1, 0].map((k) => ({ ini: inicio(k), fim: inicio(k - 1) }));

  const [tot, conv, aguard, aprov, recus, porVend, convVend, serie] = await Promise.all([
    prisma.salesQuote.aggregate({ where: emitidos, _count: true, _sum: { total: true } }),
    prisma.salesQuote.aggregate({ where: convertidos, _count: true, _sum: { total: true } }),
    prisma.salesQuote.aggregate({
      where: { AND: [base, { OR: [whereStatus("enviado"), whereStatus("aguardando")] }] },
      _count: true,
      _sum: { total: true },
    }),
    prisma.salesQuote.count({ where: { AND: [base, { status: { in: ["aprovado", "convertido"] } }] } }),
    prisma.salesQuote.count({ where: { AND: [base, { status: "recusado" }] } }),
    prisma.salesQuote.groupBy({ by: ["sellerId", "sellerName"], where: emitidos, _count: true, _sum: { total: true } }),
    prisma.salesQuote.groupBy({ by: ["sellerId"], where: convertidos, _count: true, _sum: { total: true } }),
    Promise.all(
      meses.map(async ({ ini, fim }) => {
        const doMes = { issuedAt: { gte: ini, lt: fim } };
        const esc = escopoComercial(a);
        const vend = a.veTudo && f.vendedor ? { sellerId: f.vendedor } : {};
        const [o, c] = await Promise.all([
          prisma.salesQuote.aggregate({ where: { ...esc, ...vend, ...doMes, status: { notIn: ["rascunho", "cancelado"] } }, _sum: { total: true } }),
          prisma.salesQuote.aggregate({ where: { ...esc, ...vend, ...doMes, status: "convertido", order: { status: { not: "cancelado" } } }, _sum: { total: true } }),
        ]);
        const d = new Date(ini.getTime());
        return {
          label: `${MES[d.getUTCMonth()]}/${String(d.getUTCFullYear()).slice(2)}`,
          orcado: money(o._sum.total),
          convertido: money(c._sum.total),
        };
      }),
    ),
  ]);
  const cv = new Map(convVend.map((v) => [v.sellerId, v]));
  return {
    emitidos: tot._count,
    valorOrcado: money(tot._sum.total),
    aguardando: aguard._count,
    valorAguardando: money(aguard._sum.total),
    aprovados: aprov,
    recusados: recus,
    convertidos: conv._count,
    valorConvertido: money(conv._sum.total),
    taxaConversao: tot._count ? Math.round((conv._count / tot._count) * 1000) / 10 : 0,
    serie,
    vendedores: porVend
      .map((v) => ({
        nome: v.sellerName || "Sem responsável",
        emitidos: v._count,
        convertidos: cv.get(v.sellerId)?._count ?? 0,
        valor: money(cv.get(v.sellerId)?._sum.total),
      }))
      .sort((p, q) => q.valor - p.valor || q.emitidos - p.emitidos)
      .slice(0, 10),
  };
}

/** Quem já fez orçamento ou pedido — para o filtro de responsável. */
export async function vendedoresComerciais(a: AtorComercial) {
  if (!a.veTudo) return [];
  const l = await prisma.salesQuote.findMany({
    where: { organizationId: a.org, sellerId: { not: null } },
    distinct: ["sellerId"],
    select: { sellerId: true, sellerName: true },
    orderBy: { sellerId: "asc" },
    take: 200,
  });
  return l.map((v) => ({ id: v.sellerId!, name: v.sellerName })).sort((p, q) => p.name.localeCompare(q.name));
}
