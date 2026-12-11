import "server-only";
import { prisma, orgTx, type Tx } from "@/lib/db";
import { money } from "./money";
import { parseInvoiceXml } from "./invoice-import";
import { applyStockMovement, localBloqueadoTx } from "./stock-ledger";
import { resolveUserLocation } from "./locations";
import {
  conferir,
  custoMedio,
  lerDuplicatas,
  lerItens,
  lerTotais,
  sugerirPedido,
  type Divergencia,
  type Duplicata,
  type Tolerancias,
} from "./purchase-rules";

// ---------------------------------------------------------------------------
// DOCUMENTO DE ENTRADA (D65) — o núcleo de compras.
//
// Uma nota de fornecedor chega por três caminhos (XML importado, DF-e
// capturado, chave digitada) e vira UMA linha em ImportedInvoice, única por
// empresa + chave de acesso. A partir daí o caminho é o mesmo:
//
//   faturado ──receber──▶ recebido ──concluir conferência──▶ conferido
//
// Estoque e contas a pagar só nascem na CONCLUSÃO, dentro de uma transação,
// e a conclusão é condicional (etapa = recebido): duas conclusões
// simultâneas dão UMA entrada. Os títulos têm chave única
// (empresa, nota, parcela) — não há como duplicar.
// ---------------------------------------------------------------------------

export interface Actor {
  id: string;
  name: string;
}

const digits = (s: string) => (s ?? "").replace(/\D/g, "");
const round2 = (n: number) => Math.round(n * 100) / 100;
const PEDIDO_ABERTO = ["aberto", "enviado", "confirmado", "parcial"];

export async function getPurchaseSettings(org: string) {
  const s = await prisma.purchaseSettings.findUnique({ where: { organizationId: org } });
  return {
    exigeAprovacao: s?.exigeAprovacao ?? false,
    autoAprovarAte: money(s?.autoAprovarAte),
    aprovacoesNecessarias: s?.aprovacoesNecessarias ?? 1,
    toleranciaQtdBps: s?.toleranciaQtdBps ?? 0,
    toleranciaValorBps: s?.toleranciaValorBps ?? 0,
    bloquearDivergenciaQtd: s?.bloquearDivergenciaQtd ?? true,
    bloquearDivergenciaValor: s?.bloquearDivergenciaValor ?? true,
    cienciaAutomatica: s?.cienciaAutomatica ?? false,
    entradaAntecipada: s?.entradaAntecipada ?? false,
  };
}

function tolerancias(s: Awaited<ReturnType<typeof getPurchaseSettings>>): Tolerancias {
  return {
    qtdBps: s.toleranciaQtdBps,
    valorBps: s.toleranciaValorBps,
    bloquearQtd: s.bloquearDivergenciaQtd,
    bloquearValor: s.bloquearDivergenciaValor,
  };
}

/** Produto interno de cada item: vínculo do fornecedor → GTIN → código. */
async function resolverProdutos(
  org: string,
  supplierId: string | null,
  itens: { cProd: string; ean: string }[],
): Promise<(string | null)[]> {
  const cods = itens.map((i) => i.cProd).filter(Boolean);
  const eans = itens.map((i) => i.ean).filter(Boolean);
  const [vinculos, porEan, porSku] = await Promise.all([
    supplierId && cods.length
      ? prisma.productSupplier.findMany({
          where: { organizationId: org, supplierId, supplierSku: { in: cods } },
          select: { supplierSku: true, productId: true },
        })
      : Promise.resolve([]),
    eans.length
      ? prisma.product.findMany({
          where: { organizationId: org, barcode: { in: eans } },
          select: { id: true, barcode: true },
        })
      : Promise.resolve([]),
    cods.length
      ? prisma.product.findMany({
          where: { organizationId: org, sku: { in: cods } },
          select: { id: true, sku: true },
        })
      : Promise.resolve([]),
  ]);
  const v = new Map(vinculos.map((x) => [x.supplierSku, x.productId]));
  const e = new Map(porEan.map((x) => [x.barcode, x.id]));
  const k = new Map(porSku.map((x) => [x.sku, x.id]));
  return itens.map(
    (i) => (i.cProd && v.get(i.cProd)) || (i.ean && e.get(i.ean)) || (i.cProd && k.get(i.cProd)) || null,
  );
}

export interface ResumoDocumento {
  chave: string;
  modelo?: string;
  emitCnpj: string;
  emitNome: string;
  total: number;
  dhEmi: Date | null;
  situacao?: "autorizada" | "cancelada" | "denegada";
  manifestacao?: string;
  canceladaEm?: Date | null;
  dfeVersao?: number;
}

export type RegistroResult =
  | { ok: true; id: string; novo: boolean; enriquecido: boolean; cancelamentoAposEntrada: boolean }
  | { ok: false; error: string };

/**
 * Registra (ou enriquece) o documento de entrada. Idempotente pela chave:
 * a mesma nota importada duas vezes, ou capturada pelo DF-e depois de
 * importada, é UMA linha. Um resumo do DF-e ganha os itens quando o XML
 * completo chega; uma nota autorizada que vira cancelada é marcada — e, se já
 * tinha dado entrada, fica bloqueada para revisão (estorno não é automático).
 */
export async function registrarDocumento(
  org: string,
  input: { origem: "xml" | "dfe" | "chave"; xml?: string; resumo?: ResumoDocumento },
): Promise<RegistroResult> {
  const parsed = input.xml ? parseInvoiceXml(input.xml) : null;
  if (input.xml && !parsed) return { ok: false, error: "XML inválido ou não é NF-e." };
  const r = input.resumo;
  const chave = parsed?.chave ?? digits(r?.chave ?? "");
  if (chave.length !== 44) return { ok: false, error: "Chave de acesso inválida." };

  const emitCnpj = parsed?.emitCnpj || digits(r?.emitCnpj ?? "");
  const supplier = emitCnpj
    ? await prisma.supplier.findFirst({
        where: { organizationId: org, cnpj: emitCnpj },
        select: { id: true },
      })
    : null;

  const existente = await prisma.importedInvoice.findUnique({
    where: { organizationId_chave: { organizationId: org, chave } },
    select: { id: true, completa: true, situacao: true, etapa: true, xml: true },
  });

  const totais = input.xml ? lerTotais(input.xml) : null;
  const duplicatas: Duplicata[] = input.xml ? lerDuplicatas(input.xml) : [];
  const itens = input.xml ? lerItens(input.xml) : [];
  const produtos = itens.length ? await resolverProdutos(org, supplier?.id ?? null, itens) : [];

  const cancelada = r?.situacao === "cancelada";
  const cabecalho = {
    modelo: parsed?.modelo ?? r?.modelo ?? chave.slice(20, 22),
    serie: parsed?.serie ?? Number(chave.slice(22, 25)),
    numero: parsed?.numero ?? Number(chave.slice(25, 34)),
    emitCnpj,
    emitNome: (parsed?.emitNome || r?.emitNome || "").slice(0, 160),
    total: parsed?.total ?? r?.total ?? 0,
    itemsCount: parsed?.itemsCount ?? 0,
    dhEmi: parsed?.dhEmi ?? r?.dhEmi ?? new Date(),
    supplierId: supplier?.id ?? null,
  };

  if (existente) {
    const enriquecer = Boolean(input.xml) && (!existente.completa || !existente.xml);
    const virouCancelada = cancelada && existente.situacao !== "cancelada";
    if (!enriquecer && !virouCancelada && !r?.manifestacao)
      return { ok: true, id: existente.id, novo: false, enriquecido: false, cancelamentoAposEntrada: false };
    const jaEntrou = existente.etapa === "conferido";
    await orgTx(org, async (tx) => {
      await tx.importedInvoice.update({
        where: { id: existente.id },
        data: {
          ...(enriquecer
            ? {
                ...cabecalho,
                xml: input.xml!.slice(0, 400_000),
                completa: true,
                vFrete: totais!.vFrete,
                vDesc: totais!.vDesc,
                vImpostos: totais!.vImpostos,
                duplicatas: duplicatas as unknown as object,
              }
            : {}),
          ...(virouCancelada
            ? {
                situacao: "cancelada",
                canceladaEm: r?.canceladaEm ?? new Date(),
                // Já deu entrada no estoque/financeiro: trava para revisão.
                ...(jaEntrou ? { bloqueada: true } : {}),
              }
            : {}),
          ...(r?.manifestacao ? { manifestacao: r.manifestacao } : {}),
          ...(r?.dfeVersao ? { dfeVersao: BigInt(r.dfeVersao) } : {}),
        },
      });
      if (enriquecer) {
        await tx.importedInvoiceItem.deleteMany({ where: { invoiceId: existente.id } });
        await criarItens(tx, org, existente.id, itens, produtos);
      }
    });
    return {
      ok: true,
      id: existente.id,
      novo: false,
      enriquecido: enriquecer,
      cancelamentoAposEntrada: virouCancelada && jaEntrou,
    };
  }

  try {
    const id = await orgTx(org, async (tx) => {
      const doc = await tx.importedInvoice.create({
        data: {
          organizationId: org,
          chave,
          ...cabecalho,
          origem: input.origem,
          xml: input.xml ? input.xml.slice(0, 400_000) : "",
          completa: Boolean(input.xml),
          situacao: r?.situacao ?? "autorizada",
          canceladaEm: cancelada ? (r?.canceladaEm ?? new Date()) : null,
          manifestacao: r?.manifestacao ?? "",
          dfeVersao: r?.dfeVersao ? BigInt(r.dfeVersao) : null,
          etapa: cancelada ? "descartado" : "faturado",
          vFrete: totais?.vFrete ?? 0,
          vDesc: totais?.vDesc ?? 0,
          vImpostos: totais?.vImpostos ?? 0,
          duplicatas: duplicatas.length ? (duplicatas as unknown as object) : undefined,
          appliedStock: false,
          appliedPayable: false,
        },
      });
      await criarItens(tx, org, doc.id, itens, produtos);
      return doc.id;
    });
    // Pedido compatível: só sugere vínculo quando é convincente (e vincula
    // automaticamente apenas se houver UM candidato forte).
    if (supplier) await vincularPedidoSugerido(org, id);
    return { ok: true, id, novo: true, enriquecido: false, cancelamentoAposEntrada: false };
  } catch (e) {
    // Duas capturas simultâneas da mesma chave: a outra venceu. É a mesma nota.
    if ((e as { code?: string }).code === "P2002") {
      const ja = await prisma.importedInvoice.findUnique({
        where: { organizationId_chave: { organizationId: org, chave } },
        select: { id: true },
      });
      if (ja) return { ok: true, id: ja.id, novo: false, enriquecido: false, cancelamentoAposEntrada: false };
    }
    throw e;
  }
}

async function criarItens(
  tx: Tx,
  org: string,
  invoiceId: string,
  itens: ReturnType<typeof lerItens>,
  produtos: (string | null)[],
) {
  if (!itens.length) return;
  await tx.importedInvoiceItem.createMany({
    data: itens.map((it, i) => ({
      organizationId: org,
      invoiceId,
      nItem: it.nItem,
      cProd: it.cProd,
      ean: it.ean,
      ncm: it.ncm,
      name: it.name,
      unit: it.unit,
      qty: it.qty,
      unitCost: it.unitCost,
      total: it.total,
      productId: produtos[i] ?? null,
      lote: it.lote ?? "",
      validade: it.validade ? new Date(`${it.validade}T12:00:00-03:00`) : null,
    })),
  });
}

/** Pedidos abertos do fornecedor da nota, com produtos — para sugestão. */
async function candidatosDaNota(org: string, invoiceId: string) {
  const doc = await prisma.importedInvoice.findUnique({
    where: { id: invoiceId },
    select: { organizationId: true, supplierId: true, total: true, items: { select: { productId: true } } },
  });
  if (!doc || doc.organizationId !== org || !doc.supplierId) return null;
  const pedidos = await prisma.purchaseOrder.findMany({
    where: { organizationId: org, supplierId: doc.supplierId, status: { in: PEDIDO_ABERTO } },
    select: { id: true, total: true, createdAt: true, items: { select: { productId: true } } },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return {
    nota: {
      total: money(doc.total),
      produtos: doc.items.map((i) => i.productId).filter((x): x is string => Boolean(x)),
    },
    candidatos: pedidos.map((p) => ({
      id: p.id,
      total: money(p.total),
      createdAt: p.createdAt,
      produtos: p.items.map((i) => i.productId).filter((x): x is string => Boolean(x)),
    })),
  };
}

export async function pedidoSugerido(org: string, invoiceId: string) {
  const c = await candidatosDaNota(org, invoiceId);
  return c ? sugerirPedido(c.nota, c.candidatos) : null;
}

async function vincularPedidoSugerido(org: string, invoiceId: string) {
  const c = await candidatosDaNota(org, invoiceId);
  if (!c) return;
  const s = sugerirPedido(c.nota, c.candidatos);
  // Vínculo automático só com confiança alta; abaixo disso fica a sugestão.
  if (s && s.score >= 85)
    await prisma.importedInvoice.updateMany({
      where: { id: invoiceId, organizationId: org, orderId: null },
      data: { orderId: s.id },
    });
}

export async function vincularPedido(
  org: string,
  invoiceId: string,
  orderId: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const doc = await prisma.importedInvoice.findUnique({ where: { id: invoiceId } });
  if (!doc || doc.organizationId !== org) return { ok: false, error: "Documento não encontrado." };
  if (doc.etapa === "conferido") return { ok: false, error: "Documento já conferido — o vínculo não muda mais." };
  if (orderId) {
    const o = await prisma.purchaseOrder.findUnique({ where: { id: orderId }, select: { organizationId: true, supplierId: true, status: true } });
    if (!o || o.organizationId !== org) return { ok: false, error: "Pedido não encontrado." };
    if (doc.supplierId && o.supplierId !== doc.supplierId)
      return { ok: false, error: "O pedido é de outro fornecedor." };
    if (!PEDIDO_ABERTO.includes(o.status))
      return { ok: false, error: "O pedido não está em aberto." };
  }
  await prisma.importedInvoice.update({ where: { id: invoiceId }, data: { orderId } });
  return { ok: true };
}

/**
 * Vincula um item da nota a um produto interno e GUARDA o código do
 * fornecedor no produto×fornecedor — o próximo recebimento já casa sozinho.
 */
export async function mapearItem(
  org: string,
  itemId: string,
  productId: string,
): Promise<{ ok: boolean; error?: string }> {
  const it = await prisma.importedInvoiceItem.findUnique({
    where: { id: itemId },
    include: { invoice: { select: { supplierId: true, etapa: true } } },
  });
  if (!it || it.organizationId !== org) return { ok: false, error: "Item não encontrado." };
  if (it.invoice.etapa === "conferido") return { ok: false, error: "Documento já conferido." };
  const p = await prisma.product.findFirst({ where: { id: productId, organizationId: org }, select: { id: true } });
  if (!p) return { ok: false, error: "Produto não encontrado." };
  await orgTx(org, async (tx) => {
    await tx.importedInvoiceItem.update({ where: { id: itemId }, data: { productId } });
    if (it.invoice.supplierId && it.cProd)
      await tx.productSupplier.upsert({
        where: { productId_supplierId: { productId, supplierId: it.invoice.supplierId } },
        create: {
          organizationId: org,
          productId,
          supplierId: it.invoice.supplierId,
          supplierSku: it.cProd,
          unitCost: round2(Number(it.unitCost)),
        },
        update: { supplierSku: it.cProd, unitCost: round2(Number(it.unitCost)) },
      });
  });
  return { ok: true };
}

/** Cadastra o fornecedor a partir dos dados da nota (sugestão aceita). */
export async function cadastrarFornecedorDaNota(
  org: string,
  invoiceId: string,
): Promise<{ ok: boolean; error?: string; supplierId?: string }> {
  const doc = await prisma.importedInvoice.findUnique({ where: { id: invoiceId } });
  if (!doc || doc.organizationId !== org) return { ok: false, error: "Documento não encontrado." };
  if (!doc.emitCnpj) return { ok: false, error: "A nota não traz o CNPJ do emitente." };
  const ja = await prisma.supplier.findFirst({ where: { organizationId: org, cnpj: doc.emitCnpj }, select: { id: true } });
  const supplierId =
    ja?.id ??
    (
      await prisma.supplier.create({
        data: {
          organizationId: org,
          name: doc.emitNome || `CNPJ ${doc.emitCnpj}`,
          razaoSocial: doc.emitNome,
          cnpj: doc.emitCnpj,
        },
      })
    ).id;
  // Todas as notas do mesmo CNPJ sem fornecedor passam a apontar para ele.
  await prisma.importedInvoice.updateMany({
    where: { organizationId: org, emitCnpj: doc.emitCnpj, supplierId: null },
    data: { supplierId },
  });
  return { ok: true, supplierId };
}

export interface LinhaRecebimento {
  itemId: string;
  qtyRecebida: number;
  avaria?: number;
  note?: string;
  /** Lote e validade (AAAA-MM-DD) conferidos na chegada. D67. */
  lote?: string;
  validade?: string | null;
}

const dataLote = (v?: string | null) =>
  v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00-03:00`) : null;

/**
 * Registra a chegada física (total ou parcial). Não mexe em estoque nem em
 * dinheiro — isso é da conclusão da conferência. Pode ser refeito enquanto a
 * conferência não for concluída.
 */
export async function registrarRecebimento(
  org: string,
  invoiceId: string,
  linhas: LinhaRecebimento[],
  actor: Actor,
  note = "",
): Promise<{ ok: boolean; error?: string }> {
  const doc = await prisma.importedInvoice.findUnique({
    where: { id: invoiceId },
    include: { items: true },
  });
  if (!doc || doc.organizationId !== org) return { ok: false, error: "Documento não encontrado." };
  if (doc.situacao !== "autorizada") return { ok: false, error: "Nota cancelada ou denegada — não pode ser recebida." };
  if (doc.etapa === "conferido" || doc.etapa === "descartado")
    return { ok: false, error: "Documento já encerrado." };
  if (!doc.items.length) return { ok: false, error: "Nota sem itens (só o resumo chegou). Dê ciência para baixar o XML completo." };
  const porId = new Map(doc.items.map((i) => [i.id, i]));
  const clean = linhas
    .map((l) => ({ ...l, it: porId.get(l.itemId) }))
    .filter((l): l is LinhaRecebimento & { it: NonNullable<typeof l.it> } => Boolean(l.it));
  if (!clean.length) return { ok: false, error: "Informe o que foi recebido." };
  for (const l of clean) {
    if (!(l.qtyRecebida >= 0) || !Number.isFinite(l.qtyRecebida)) return { ok: false, error: "Quantidade inválida." };
    if ((l.avaria ?? 0) < 0 || (l.avaria ?? 0) > l.qtyRecebida)
      return { ok: false, error: "Avaria não pode passar do recebido." };
  }
  const cfg = await getPurchaseSettings(org);
  await orgTx(org, async (tx) => {
    // Entrada ANTECIPADA (D67): o que chegou vai para o estoque BLOQUEADO —
    // conta no saldo, não é vendável. Refazer o recebimento ajusta a diferença.
    const bloqueado = cfg.entradaAntecipada ? await localBloqueadoTx(tx, org) : null;
    for (const l of clean) {
      const lote = (l.lote ?? l.it.lote ?? "").trim().slice(0, 60);
      const validade = l.validade !== undefined ? dataLote(l.validade) : l.it.validade;
      let qtyBloqueada = l.it.qtyBloqueada;
      if (bloqueado && l.it.productId) {
        const alvo = Math.max(0, Math.round(l.qtyRecebida - (l.avaria ?? 0)));
        const diff = alvo - l.it.qtyBloqueada;
        if (diff !== 0)
          await applyStockMovement(tx, {
            organizationId: org,
            productId: l.it.productId,
            delta: diff,
            reason: diff > 0 ? "recebimento" : "ajuste_saida",
            refType: "invoice_bloqueado",
            refId: doc.id,
            actor,
            locationId: bloqueado,
            note: `NF ${doc.numero} · em conferência`.slice(0, 120),
            lote: lote ? { codigo: lote, validade } : undefined,
          });
        qtyBloqueada = alvo;
      }
      await tx.importedInvoiceItem.update({
        where: { id: l.itemId },
        data: {
          qtyReceived: l.qtyRecebida,
          avaria: l.avaria ?? 0,
          note: (l.note ?? "").slice(0, 200),
          lote,
          validade,
          qtyBloqueada,
        },
      });
    }
    const seq = await tx.receipt.count({ where: { organizationId: org } });
    await tx.receipt.create({
      data: {
        organizationId: org,
        orderId: doc.orderId,
        invoiceId: doc.id,
        number: `RC-${String(seq + 1).padStart(5, "0")}-${doc.numero}`,
        status: "em_conferencia",
        receivedById: actor.id,
        receivedByName: actor.name,
        note: note.slice(0, 300),
        items: {
          create: clean.map((l) => ({
            productId: l.it.productId,
            name: l.it.name,
            qtyOrdered: Math.round(Number(l.it.qty)),
            qtyReceived: Math.round(l.qtyRecebida),
            qualityOk: (l.avaria ?? 0) === 0,
            note: (l.note ?? "").slice(0, 200),
          })),
        },
      },
    });
    await tx.importedInvoice.update({
      where: { id: doc.id },
      data: { etapa: "recebido", recebidoEm: new Date() },
    });
  });
  return { ok: true };
}

/** Conferência a três vias, calculada agora (nada é gravado além do resumo). */
export async function conferirDocumento(
  org: string,
  invoiceId: string,
): Promise<{ ok: true; divergencias: Divergencia[]; bloqueia: boolean } | { ok: false; error: string }> {
  const doc = await prisma.importedInvoice.findUnique({
    where: { id: invoiceId },
    include: { items: true },
  });
  if (!doc || doc.organizationId !== org) return { ok: false, error: "Documento não encontrado." };
  const [cfg, pedido] = await Promise.all([
    getPurchaseSettings(org),
    doc.orderId
      ? prisma.purchaseOrder.findUnique({ where: { id: doc.orderId }, include: { items: true } })
      : Promise.resolve(null),
  ]);
  const divergencias = conferir({
    itens: doc.items.map((i) => ({
      id: i.id,
      productId: i.productId,
      name: i.name,
      qtyNota: Number(i.qty),
      unitCost: Number(i.unitCost),
      qtyRecebida: Number(i.qtyReceived),
      avaria: Number(i.avaria),
    })),
    pedido: pedido
      ? {
          itens: pedido.items.map((p) => ({
            orderItemId: p.id,
            productId: p.productId,
            name: p.name,
            qtyAberta: Math.max(0, p.quantity - p.receivedQty),
            unitCost: money(p.unitCost),
          })),
          frete: money(pedido.frete),
          desconto: money(pedido.desconto),
        }
      : null,
    nota: { frete: money(doc.vFrete), desconto: money(doc.vDesc) },
    tol: tolerancias(cfg),
  });
  if (doc.situacao !== "autorizada")
    divergencias.unshift({ tipo: "sem_vinculo", detalhe: "Nota cancelada na SEFAZ.", bloqueia: true });
  const bloqueia = divergencias.some((d) => d.bloqueia);
  await prisma.importedInvoice.update({
    where: { id: doc.id },
    data: { divergencias: divergencias.length, bloqueada: bloqueia || doc.bloqueada && doc.situacao !== "autorizada" },
  });
  return { ok: true, divergencias, bloqueia };
}

class JaConcluido extends Error {}

/**
 * Conclui a conferência: entrada no estoque (razão, local de quem recebeu,
 * custo médio), saldo do pedido e contas a pagar — tudo numa transação,
 * uma única vez por documento.
 */
export async function concluirConferencia(
  org: string,
  invoiceId: string,
  actor: Actor,
  opts: {
    gerarFinanceiro?: boolean;
    permitirSemRecebimento?: boolean;
    /** false = só financeiro (importação antiga sem entrada de estoque). */
    aplicarEstoque?: boolean;
  } = {},
): Promise<
  | { ok: true; jaConcluido: boolean; entradas: number; titulos: number; avisos: string[] }
  | { ok: false; error: string; divergencias?: Divergencia[] }
> {
  const conf = await conferirDocumento(org, invoiceId);
  if (!conf.ok) return conf;
  const doc = (await prisma.importedInvoice.findUnique({ where: { id: invoiceId }, include: { items: true } }))!;
  if (doc.etapa === "conferido") return { ok: true, jaConcluido: true, entradas: 0, titulos: 0, avisos: [] };
  if (doc.etapa !== "recebido" && !opts.permitirSemRecebimento)
    return { ok: false, error: "Registre o recebimento da mercadoria antes de concluir." };
  if (conf.bloqueia)
    return { ok: false, error: "Há divergências que bloqueiam a conclusão.", divergencias: conf.divergencias };

  const gerarFinanceiro = opts.gerarFinanceiro !== false;
  const locationId = await resolveUserLocation(org, actor.id);
  const avisos: string[] = [];
  const temDivergenciaValor = conf.divergencias.some((d) =>
    ["preco_nota_pedido", "frete", "desconto"].includes(d.tipo),
  );

  // Pedido já tem títulos (recebimento pelo fluxo antigo)? Então a nota não
  // gera outros — seria pagar a mesma compra duas vezes.
  const titulosDoPedido = doc.orderId
    ? await prisma.financialEntry.count({
        where: { organizationId: org, purchaseOrderId: doc.orderId, status: { not: "cancelado" } },
      })
    : 0;
  if (titulosDoPedido > 0 && gerarFinanceiro)
    avisos.push("O pedido já tinha contas a pagar lançadas no recebimento — nenhum título novo foi gerado.");

  let entradas = 0;
  let titulos = 0;
  try {
    await orgTx(org, async (tx) => {
      const pegou = await tx.importedInvoice.updateMany({
        where: { id: doc.id, organizationId: org, etapa: { in: ["recebido", "faturado"] }, conferidoEm: null },
        data: { etapa: "conferido", conferidoEm: new Date(), conferidoPor: actor.name.slice(0, 120) },
      });
      if (pegou.count === 0) throw new JaConcluido();

      const pedidoItens = doc.orderId
        ? await tx.purchaseOrderItem.findMany({ where: { orderId: doc.orderId } })
        : [];

      for (const it of opts.aplicarEstoque === false ? [] : doc.items) {
        if (!it.productId) continue;
        const recebido = opts.permitirSemRecebimento && doc.etapa === "faturado" ? Number(it.qty) : Number(it.qtyReceived);
        const qtd = Math.round(recebido - Number(it.avaria));
        if (qtd <= 0) continue;
        if (qtd !== recebido - Number(it.avaria))
          avisos.push(`${it.name}: quantidade fracionada arredondada para ${qtd} no estoque.`);
        const prod = await tx.product.findFirst({
          where: { id: it.productId, organizationId: org },
          select: { stock: true, cost: true },
        });
        const lote = it.lote ? { codigo: it.lote, validade: it.validade } : undefined;
        const nota = `NF ${doc.numero} · ${doc.emitNome}`.slice(0, 120);
        // Já estava no estoque BLOQUEADO (entrada antecipada)? Libera de lá
        // para o local de venda; o que passar disso entra; o que sobrar no
        // bloqueado (ex.: avaria achada na conferência) sai.
        const bloq = it.qtyBloqueada;
        if (bloq > 0) {
          const localBloq = await localBloqueadoTx(tx, org);
          const libera = Math.min(bloq, qtd);
          if (libera > 0) {
            await applyStockMovement(tx, { organizationId: org, productId: it.productId, delta: -libera, reason: "transferencia", refType: "invoice", refId: doc.id, actor, locationId: localBloq, note: `${nota} · liberado` });
            await applyStockMovement(tx, { organizationId: org, productId: it.productId, delta: libera, reason: "transferencia", refType: "invoice", refId: doc.id, actor, locationId, note: `${nota} · liberado`, lote });
          }
          if (bloq > qtd)
            await applyStockMovement(tx, { organizationId: org, productId: it.productId, delta: -(bloq - qtd), reason: "ajuste_saida", refType: "invoice", refId: doc.id, actor, locationId: localBloq, note: `${nota} · não aprovado na conferência` });
          if (qtd > bloq)
            await applyStockMovement(tx, { organizationId: org, productId: it.productId, delta: qtd - bloq, reason: "recebimento", refType: "invoice", refId: doc.id, actor, locationId, note: nota, lote });
          await tx.importedInvoiceItem.update({ where: { id: it.id }, data: { qtyBloqueada: 0 } });
        } else {
          await applyStockMovement(tx, {
            organizationId: org,
            productId: it.productId,
            delta: qtd,
            reason: "recebimento",
            refType: "invoice",
            refId: doc.id,
            actor,
            locationId,
            note: nota,
            lote,
          });
        }
        if (prod)
          await tx.product.update({
            where: { id: it.productId },
            // O saldo bloqueado já estava no total: não pesa duas vezes no custo.
            data: { cost: custoMedio(prod.stock - bloq, money(prod.cost), qtd, Number(it.unitCost)) },
          });
        entradas++;
        // Saldo do pedido: abate no item correspondente.
        const pi = pedidoItens.find((p) => p.productId === it.productId && p.receivedQty < p.quantity);
        if (pi) {
          const abate = Math.min(qtd, pi.quantity - pi.receivedQty);
          await tx.purchaseOrderItem.update({ where: { id: pi.id }, data: { receivedQty: { increment: abate } } });
          pi.receivedQty += abate;
        }
      }

      if (doc.orderId) {
        const fresh = await tx.purchaseOrderItem.findMany({ where: { orderId: doc.orderId } });
        const tudo = fresh.length > 0 && fresh.every((p) => p.receivedQty >= p.quantity);
        const algum = fresh.some((p) => p.receivedQty > 0);
        await tx.purchaseOrder.update({
          where: { id: doc.orderId },
          data: { status: tudo ? "recebido" : algum ? "parcial" : undefined, receivedAt: tudo ? new Date() : undefined },
        });
      }

      if (gerarFinanceiro && titulosDoPedido === 0 && money(doc.total) > 0) {
        const supplier = doc.supplierId
          ? await tx.supplier.findUnique({ where: { id: doc.supplierId }, select: { paymentTermDays: true } })
          : null;
        const dups = (Array.isArray(doc.duplicatas) ? doc.duplicatas : []) as unknown as Duplicata[];
        const parcelas: { n: number; venc: Date; valor: number }[] = dups.length
          ? dups.map((d, i) => ({ n: i + 1, venc: new Date(`${d.venc}T12:00:00-03:00`), valor: d.valor }))
          : [
              {
                n: 0,
                venc: new Date(Date.now() + (supplier?.paymentTermDays || 28) * 864e5),
                valor: money(doc.total),
              },
            ];
        const label = doc.modelo === "57" ? "CT-e" : "NF-e";
        for (const p of parcelas) {
          await tx.financialEntry.create({
            data: {
              organizationId: org,
              kind: "pagar",
              description: `${label} ${doc.numero}${parcelas.length > 1 ? ` · parc. ${p.n}/${parcelas.length}` : ""} · ${doc.emitNome || "Fornecedor"}`.slice(0, 120),
              category: doc.modelo === "57" ? "Fretes" : "Mercadorias",
              amount: p.valor,
              status: "pendente",
              dueDate: p.venc,
              supplierId: doc.supplierId,
              purchaseOrderId: doc.orderId,
              importedInvoiceId: doc.id,
              parcela: p.n,
              // Divergência de valor aceita pela regra: título nasce TRAVADO.
              bloqueado: temDivergenciaValor,
            },
          });
          titulos++;
        }
        if (temDivergenciaValor)
          avisos.push("Títulos gerados com pagamento bloqueado até revisar a divergência de valor.");
      }

      await tx.importedInvoice.update({
        where: { id: doc.id },
        data: { appliedStock: entradas > 0, appliedPayable: titulos > 0 },
      });
      if (doc.orderId)
        await tx.receipt.updateMany({ where: { invoiceId: doc.id }, data: { status: "aprovado" } });
    });
  } catch (e) {
    if (e instanceof JaConcluido) return { ok: true, jaConcluido: true, entradas: 0, titulos: 0, avisos: [] };
    if ((e as { code?: string }).code === "P2002")
      return { ok: true, jaConcluido: true, entradas: 0, titulos: 0, avisos: ["Títulos desta nota já existiam."] };
    throw e;
  }
  return { ok: true, jaConcluido: false, entradas, titulos, avisos };
}

/** Descarta (ex.: desconhecimento da operação). Nada entra. */
export async function descartarDocumento(
  org: string,
  invoiceId: string,
  actor: Actor = { id: "", name: "Sistema" },
): Promise<{ ok: boolean; error?: string }> {
  let ok = false;
  await orgTx(org, async (tx) => {
    const r = await tx.importedInvoice.updateMany({
      where: { id: invoiceId, organizationId: org, etapa: { in: ["faturado", "recebido"] } },
      data: { etapa: "descartado" },
    });
    if (!r.count) return;
    ok = true;
    // Mercadoria que estava no estoque BLOQUEADO volta ao fornecedor (D67).
    const bloqueados = await tx.importedInvoiceItem.findMany({
      where: { invoiceId, organizationId: org, qtyBloqueada: { gt: 0 }, productId: { not: null } },
    });
    if (!bloqueados.length) return;
    const localBloq = await localBloqueadoTx(tx, org);
    for (const it of bloqueados) {
      await applyStockMovement(tx, {
        organizationId: org,
        productId: it.productId!,
        delta: -it.qtyBloqueada,
        reason: "devolucao_fornecedor",
        refType: "invoice",
        refId: invoiceId,
        actor,
        locationId: localBloq,
        note: "Documento descartado — mercadoria em conferência devolvida",
      });
      await tx.importedInvoiceItem.update({ where: { id: it.id }, data: { qtyBloqueada: 0 } });
    }
  });
  return ok ? { ok: true } : { ok: false, error: "Documento não pode ser descartado (já conferido ou inexistente)." };
}

// ---------------------------------------------------------------------------
// IMPORTAÇÃO DE XML (tela Importação) — agora pelo mesmo núcleo.
//
// Antes: `commitInvoices` somava direto em Product.stock (fora do razão e do
// saldo por LOCAL — o PDV, que lê o saldo do local, não vendia o que entrou)
// e criava a conta a pagar sem vínculo, duplicando a do recebimento do pedido.
// Agora cada XML vira documento de entrada e a "entrada direta" é uma
// conferência concluída sem etapa física (comportamento que a tela oferecia).
// ---------------------------------------------------------------------------

export interface ImportOptions {
  applyStock?: boolean;
  applyPayable?: boolean;
  createProducts?: boolean;
}

export async function importarXmls(
  org: string,
  files: { name: string; text: string }[],
  options: ImportOptions,
  actor: Actor,
): Promise<{
  ok: true;
  imported: number;
  skipped: number;
  stockUpdated: number;
  productsCreated: number;
  payables: number;
  pendentes: number;
}> {
  const applyStock = options.applyStock !== false;
  const applyPayable = options.applyPayable !== false;
  const createProducts = options.createProducts !== false;
  let imported = 0;
  let skipped = 0;
  let stockUpdated = 0;
  let productsCreated = 0;
  let payables = 0;
  let pendentes = 0;

  for (const f of files) {
    const reg = await registrarDocumento(org, { origem: "xml", xml: f.text });
    if (!reg.ok || !reg.novo) {
      skipped++;
      continue;
    }
    imported++;
    if (!applyStock && !applyPayable) continue;

    if (applyStock && createProducts) {
      // Itens sem produto: cria o produto (comportamento da tela) e o vínculo
      // com o código do fornecedor, para a próxima nota casar sozinha.
      const semVinculo = await prisma.importedInvoiceItem.findMany({
        where: { invoiceId: reg.id, productId: null },
      });
      for (const it of semVinculo) {
        const novo = await prisma.product.create({
          data: {
            organizationId: org,
            name: it.name.slice(0, 120),
            barcode: it.ean,
            sku: it.cProd.slice(0, 40),
            ncm: it.ncm,
            cost: round2(Number(it.unitCost)),
            price: 0,
            stock: 0,
          },
        });
        productsCreated++;
        await mapearItem(org, it.id, novo.id);
      }
    }
    // Recebido = faturado (a tela não tem etapa física).
    const itens = await prisma.importedInvoiceItem.findMany({ where: { invoiceId: reg.id } });
    for (const it of itens)
      await prisma.importedInvoiceItem.update({ where: { id: it.id }, data: { qtyReceived: it.qty } });
    if (itens.some((i) => !i.productId) && applyStock) {
      // Sem produto para algum item e sem criar: fica para conferência manual.
      pendentes++;
      continue;
    }
    const r = await concluirConferencia(org, reg.id, actor, {
      permitirSemRecebimento: true,
      gerarFinanceiro: applyPayable,
      aplicarEstoque: applyStock,
    });
    if (r.ok) {
      stockUpdated += r.entradas;
      payables += r.titulos;
    } else pendentes++;
  }
  return { ok: true, imported, skipped, stockUpdated, productsCreated, payables, pendentes };
}

// ---------------------------------------------------------------------------
// Detalhe do documento (tela de recebimento/conferência).
// ---------------------------------------------------------------------------

export async function getDocumentoDetalhe(org: string, id: string) {
  const doc = await prisma.importedInvoice.findUnique({
    where: { id },
    include: { items: { orderBy: { nItem: "asc" } } },
  });
  if (!doc || doc.organizationId !== org) return null;
  const [supplier, pedido, candidatos, sugestao, produtos, titulos, conf] = await Promise.all([
    doc.supplierId
      ? prisma.supplier.findUnique({ where: { id: doc.supplierId }, select: { id: true, name: true, cnpj: true, paymentTermDays: true } })
      : Promise.resolve(null),
    doc.orderId
      ? prisma.purchaseOrder.findUnique({ where: { id: doc.orderId }, include: { items: true } })
      : Promise.resolve(null),
    doc.supplierId
      ? prisma.purchaseOrder.findMany({
          where: { organizationId: org, supplierId: doc.supplierId, status: { in: PEDIDO_ABERTO } },
          select: { id: true, total: true, createdAt: true, status: true },
          orderBy: { createdAt: "desc" },
          take: 20,
        })
      : Promise.resolve([]),
    doc.supplierId && !doc.orderId ? pedidoSugerido(org, id) : Promise.resolve(null),
    prisma.product.findMany({
      where: { organizationId: org },
      select: { id: true, name: true, sku: true, barcode: true },
      orderBy: { name: "asc" },
      take: 2000,
    }),
    prisma.financialEntry.findMany({
      where: { organizationId: org, importedInvoiceId: id },
      orderBy: { parcela: "asc" },
      select: { id: true, amount: true, dueDate: true, status: true, bloqueado: true, parcela: true },
    }),
    doc.etapa === "faturado" || doc.etapa === "recebido" ? conferirDocumento(org, id) : Promise.resolve(null),
  ]);
  const nomeProduto = new Map(produtos.map((p) => [p.id, p.name]));
  const dups = (Array.isArray(doc.duplicatas) ? doc.duplicatas : []) as unknown as Duplicata[];
  return {
    id: doc.id,
    chave: doc.chave,
    modelo: doc.modelo,
    numero: doc.numero,
    serie: doc.serie,
    emitCnpj: doc.emitCnpj,
    emitNome: doc.emitNome,
    dhEmi: doc.dhEmi.toISOString(),
    total: money(doc.total),
    frete: money(doc.vFrete),
    desconto: money(doc.vDesc),
    impostos: money(doc.vImpostos),
    origem: doc.origem,
    situacao: doc.situacao,
    completa: doc.completa,
    manifestacao: doc.manifestacao,
    etapa: doc.etapa,
    bloqueada: doc.bloqueada,
    conferidoPor: doc.conferidoPor,
    conferidoEm: doc.conferidoEm?.toISOString() ?? null,
    temXml: Boolean(doc.xml),
    duplicatas: dups,
    supplier,
    pedido: pedido
      ? {
          id: pedido.id,
          codigo: `PC-${pedido.id.slice(-6).toUpperCase()}`,
          total: money(pedido.total),
          status: pedido.status,
          itens: pedido.items.map((i) => ({
            productId: i.productId,
            name: i.name,
            quantity: i.quantity,
            receivedQty: i.receivedQty,
            unitCost: money(i.unitCost),
          })),
        }
      : null,
    candidatos: candidatos.map((c) => ({
      id: c.id,
      codigo: `PC-${c.id.slice(-6).toUpperCase()}`,
      total: money(c.total),
      status: c.status,
      criado: c.createdAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    })),
    sugestao,
    produtos: produtos.map((p) => ({ id: p.id, label: `${p.name}${p.sku ? ` · ${p.sku}` : ""}${p.barcode ? ` · ${p.barcode}` : ""}` })),
    itens: doc.items.map((i) => ({
      id: i.id,
      nItem: i.nItem,
      cProd: i.cProd,
      ean: i.ean,
      ncm: i.ncm,
      name: i.name,
      unit: i.unit,
      qty: Number(i.qty),
      unitCost: Number(i.unitCost),
      total: money(i.total),
      productId: i.productId,
      productName: i.productId ? (nomeProduto.get(i.productId) ?? "") : "",
      qtyReceived: Number(i.qtyReceived),
      avaria: Number(i.avaria),
      lote: i.lote,
      validade: i.validade ? i.validade.toISOString().slice(0, 10) : "",
      qtyBloqueada: i.qtyBloqueada,
    })),
    titulos: titulos.map((t) => ({
      id: t.id,
      parcela: t.parcela,
      valor: money(t.amount),
      vencimento: t.dueDate.toISOString(),
      status: t.status,
      bloqueado: t.bloqueado,
    })),
    divergencias: conf && conf.ok ? conf.divergencias : [],
    bloqueia: conf && conf.ok ? conf.bloqueia : false,
  };
}

export type DocumentoDetalhe = NonNullable<Awaited<ReturnType<typeof getDocumentoDetalhe>>>;
