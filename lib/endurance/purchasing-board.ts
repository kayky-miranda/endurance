import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { money } from "./money";
import { getPurchaseSettings } from "./purchase-docs";

// ---------------------------------------------------------------------------
// Quadro de compras (Kanban, D65). Seis colunas, cada uma vinda de onde o dado
// já mora — nada é duplicado para alimentar a tela:
//
//   Requisição ← PurchaseRequisition (aberta/em aprovação/aprovada)
//   Pedido     ← PurchaseOrder (aberto/enviado/confirmado/parcial)
//   Aprovação  ← PurchaseOrder aguardando_aprovacao
//   Faturado   ← ImportedInvoice etapa faturado (DF-e ou XML)
//   Recebido   ← ImportedInvoice etapa recebido (conferência pendente)
//   Conferido  ← ImportedInvoice etapa conferido
//
// Cada coluna traz a CONTAGEM total e os primeiros N cartões (mais recentes):
// empresa com milhares de notas não carrega milhares de cartões.
// ---------------------------------------------------------------------------

export type ColunaId = "requisicao" | "pedido" | "aprovacao" | "faturado" | "recebido" | "conferido";

export interface Cartao {
  id: string;
  tipo: "requisicao" | "pedido" | "nota";
  numero: string;
  titulo: string;
  documento: string;
  valor: number;
  itens: number;
  criadoEm: string;
  previsao: string | null;
  condicao: string;
  responsavel: string;
  status: string;
  alertas: { tom: "erro" | "aviso" | "info"; texto: string }[];
  /** Pedido reprovado ou devolvido: precisa voltar para a aprovação. */
  reenviar?: boolean;
  href: string;
}

export interface Coluna {
  id: ColunaId;
  titulo: string;
  total: number;
  valor: number;
  cartoes: Cartao[];
}

export interface FiltrosQuadro {
  q?: string;
  fornecedor?: string;
  de?: string;
  ate?: string;
}

const POR_COLUNA = 30;
const dia = (d: Date) =>
  d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "2-digit" });
const cnpjFmt = (c: string) =>
  c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : c;

function periodo(f: FiltrosQuadro) {
  const ok = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  const de = ok(f.de);
  const ate = ok(f.ate);
  if (!de && !ate) return undefined;
  return {
    ...(de ? { gte: new Date(`${de}T00:00:00-03:00`) } : {}),
    ...(ate ? { lt: new Date(new Date(`${ate}T00:00:00-03:00`).getTime() + 864e5) } : {}),
  };
}

export async function getQuadroCompras(org: string, f: FiltrosQuadro = {}, slug = ""): Promise<Coluna[]> {
  const q = (f.q ?? "").trim();
  const qd = q.replace(/\D/g, "");
  const criado = periodo(f);
  const agora = new Date();

  const whereReq: Prisma.PurchaseRequisitionWhereInput = {
    organizationId: org,
    status: { in: ["aberta", "em_aprovacao", "aprovada"] },
    ...(criado ? { createdAt: criado } : {}),
    ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { requesterName: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const basePed = (status: string[]): Prisma.PurchaseOrderWhereInput => ({
    organizationId: org,
    status: { in: status },
    ...(f.fornecedor ? { supplierId: f.fornecedor } : {}),
    ...(criado ? { createdAt: criado } : {}),
    ...(q
      ? {
          OR: [
            { supplier: { name: { contains: q, mode: "insensitive" } } },
            ...(qd ? [{ supplier: { cnpj: { contains: qd } } }] : []),
            { id: { endsWith: q.toLowerCase() } },
          ],
        }
      : {}),
  });
  const baseNota = (etapa: string): Prisma.ImportedInvoiceWhereInput => ({
    organizationId: org,
    etapa,
    ...(f.fornecedor ? { supplierId: f.fornecedor } : {}),
    ...(criado ? { dhEmi: criado } : {}),
    ...(q
      ? {
          OR: [
            { emitNome: { contains: q, mode: "insensitive" } },
            ...(qd ? [{ emitCnpj: { contains: qd } }, { chave: { contains: qd } }] : []),
            ...(Number.isFinite(Number(q)) ? [{ numero: Number(q) }] : []),
          ],
        }
      : {}),
  });

  const incluiPedido = {
    supplier: { select: { name: true, cnpj: true } },
    _count: { select: { items: true } },
  } as const;
  const incluiNota = { _count: { select: { items: true } } } as const;

  const cfg = await getPurchaseSettings(org);
  const wPed = basePed(["aberto", "reprovado", "enviado", "confirmado", "parcial"]);
  const wApr = basePed(["aguardando_aprovacao"]);
  const wFat = baseNota("faturado");
  const wRec = baseNota("recebido");
  const wConf = baseNota("conferido");

  const [
    nReq, reqs, nPed, peds, nApr, aprs, nFat, fats, nRec, recs, nConf, confs,
    sReq, sPed, sApr, sFat, sRec, sConf,
  ] = await Promise.all([
    prisma.purchaseRequisition.count({ where: whereReq }),
    prisma.purchaseRequisition.findMany({ where: whereReq, orderBy: { createdAt: "desc" }, take: POR_COLUNA, include: { _count: { select: { items: true } } } }),
    prisma.purchaseOrder.count({ where: wPed }),
    prisma.purchaseOrder.findMany({ where: wPed, orderBy: { createdAt: "desc" }, take: POR_COLUNA, include: incluiPedido }),
    prisma.purchaseOrder.count({ where: wApr }),
    prisma.purchaseOrder.findMany({ where: wApr, orderBy: { createdAt: "desc" }, take: POR_COLUNA, include: incluiPedido }),
    prisma.importedInvoice.count({ where: wFat }),
    prisma.importedInvoice.findMany({ where: wFat, orderBy: { dhEmi: "desc" }, take: POR_COLUNA, include: incluiNota }),
    prisma.importedInvoice.count({ where: wRec }),
    prisma.importedInvoice.findMany({ where: wRec, orderBy: { recebidoEm: "desc" }, take: POR_COLUNA, include: incluiNota }),
    prisma.importedInvoice.count({ where: wConf }),
    prisma.importedInvoice.findMany({ where: wConf, orderBy: { conferidoEm: "desc" }, take: POR_COLUNA, include: incluiNota }),
    prisma.purchaseRequisition.aggregate({ where: whereReq, _sum: { estimatedTotal: true } }),
    prisma.purchaseOrder.aggregate({ where: wPed, _sum: { total: true } }),
    prisma.purchaseOrder.aggregate({ where: wApr, _sum: { total: true } }),
    prisma.importedInvoice.aggregate({ where: wFat, _sum: { total: true } }),
    prisma.importedInvoice.aggregate({ where: wRec, _sum: { total: true } }),
    prisma.importedInvoice.aggregate({ where: wConf, _sum: { total: true } }),
  ]);

  const base = `/espaco/${slug}/m`;
  const cartaoPedido = (o: (typeof peds)[number]): Cartao => {
    const alertas: Cartao["alertas"] = [];
    if (o.expectedDate && o.expectedDate < agora && ["enviado", "confirmado", "parcial"].includes(o.status))
      alertas.push({ tom: "erro", texto: "Entrega atrasada" });
    if (o.status === "parcial") alertas.push({ tom: "aviso", texto: "Recebido em parte — saldo pendente" });
    if (o.status === "aguardando_aprovacao") alertas.push({ tom: "info", texto: "Aguardando aprovação" });
    const reenviar =
      o.status === "reprovado" ||
      (o.status === "aberto" && cfg.exigeAprovacao && !o.approvedAt && money(o.total) > cfg.autoAprovarAte);
    if (o.status === "reprovado") alertas.push({ tom: "erro", texto: "Reprovado" });
    else if (reenviar) alertas.push({ tom: "aviso", texto: "Precisa de aprovação" });
    return {
      id: o.id,
      tipo: "pedido",
      numero: `PC-${o.id.slice(-6).toUpperCase()}`,
      titulo: o.supplier.name,
      documento: cnpjFmt(o.supplier.cnpj),
      valor: money(o.total),
      itens: o._count.items,
      criadoEm: dia(o.createdAt),
      previsao: o.expectedDate ? dia(o.expectedDate) : null,
      condicao: o.paymentTerm,
      responsavel: "",
      status: o.status,
      alertas,
      reenviar,
      href: `${base}/pedidos_compra?pedido=${o.id}`,
    };
  };
  const cartaoNota = (n: (typeof fats)[number]): Cartao => {
    const alertas: Cartao["alertas"] = [];
    if (n.situacao === "cancelada") alertas.push({ tom: "erro", texto: "Cancelada pelo emitente" });
    if (n.bloqueada) alertas.push({ tom: "erro", texto: "Bloqueada — revisar" });
    if (n.divergencias > 0) alertas.push({ tom: "aviso", texto: `${n.divergencias} divergência(s)` });
    if (!n.supplierId) alertas.push({ tom: "aviso", texto: "Fornecedor não cadastrado" });
    if (!n.orderId && n.modelo !== "57") alertas.push({ tom: "info", texto: "Sem pedido vinculado" });
    if (!n.completa) alertas.push({ tom: "info", texto: "Só resumo — dar ciência" });
    const doc = n.modelo === "57" ? "CT-e" : n.modelo === "65" ? "NFC-e" : "NF-e";
    return {
      id: n.id,
      tipo: "nota",
      numero: `${doc} nº ${n.numero}`,
      titulo: n.emitNome || "Emitente sem nome",
      documento: cnpjFmt(n.emitCnpj),
      valor: money(n.total),
      itens: n._count.items,
      criadoEm: dia(n.dhEmi),
      previsao: null,
      condicao: Array.isArray(n.duplicatas) && n.duplicatas.length > 1 ? `${n.duplicatas.length} parcelas` : "",
      responsavel: n.conferidoPor,
      status: n.origem === "dfe" ? "capturada (DF-e)" : n.origem === "xml" ? "importada (XML)" : n.origem,
      alertas,
      href: `${base}/compras/nota/${n.id}`,
    };
  };

  return [
    {
      id: "requisicao",
      titulo: "Requisição",
      total: nReq,
      valor: money(sReq._sum.estimatedTotal),
      cartoes: reqs.map((r) => ({
        id: r.id,
        tipo: "requisicao" as const,
        numero: r.number,
        titulo: r.requesterName || "Solicitação",
        documento: "",
        valor: money(r.estimatedTotal),
        itens: r._count.items,
        criadoEm: dia(r.createdAt),
        previsao: null,
        condicao: "",
        responsavel: r.requesterName,
        status: r.status,
        alertas: [
          ...(r.priority === "urgente" ? [{ tom: "erro" as const, texto: "Urgente" }] : r.priority === "alta" ? [{ tom: "aviso" as const, texto: "Prioridade alta" }] : []),
          ...(r.status === "em_aprovacao" ? [{ tom: "info" as const, texto: "Em aprovação" }] : []),
        ],
        href: `${base}/solicitacoes?solicitacao=${r.id}`,
      })),
    },
    { id: "pedido", titulo: "Pedido de compra", total: nPed, valor: money(sPed._sum.total), cartoes: peds.map(cartaoPedido) },
    { id: "aprovacao", titulo: "Aprovação", total: nApr, valor: money(sApr._sum.total), cartoes: aprs.map(cartaoPedido) },
    { id: "faturado", titulo: "Faturado pelo fornecedor", total: nFat, valor: money(sFat._sum.total), cartoes: fats.map(cartaoNota) },
    { id: "recebido", titulo: "Recebido", total: nRec, valor: money(sRec._sum.total), cartoes: recs.map(cartaoNota) },
    { id: "conferido", titulo: "Conferido", total: nConf, valor: money(sConf._sum.total), cartoes: confs.map(cartaoNota) },
  ];
}
