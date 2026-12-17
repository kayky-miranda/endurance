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
  /** Primeiro vencimento (notas). */
  vencimento?: string | null;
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

export const ETAPAS: ColunaId[] = ["requisicao", "pedido", "aprovacao", "faturado", "recebido", "conferido"];

export interface FiltrosQuadro {
  q?: string;
  fornecedor?: string;
  de?: string;
  ate?: string;
  centro?: string;
  produto?: string;
  /** Etapa paginada na vista em tabela. */
  etapa?: string;
  pagina?: number;
  /** Nome de quem pediu, criou o pedido ou conferiu a nota. */
  responsavel?: string;
  /** Unidade (local de entrega do pedido). */
  local?: string;
  situacao?: string;
  ord?: string;
  dir?: string;
}

/** Recortes de "o que precisa de atenção". */
export const SITUACOES = {
  atrasado: "Entrega atrasada",
  divergencia: "Com divergência ou bloqueio",
  sem_fornecedor: "Fornecedor não cadastrado",
  sem_pedido: "Nota sem pedido",
  urgente: "Requisição urgente ou prioritária",
} as const;
const NENHUM = { id: { in: [] as string[] } };

function recorteReq(f: FiltrosQuadro, agora: Date): Prisma.PurchaseRequisitionWhereInput[] {
  return [
    f.responsavel ? { requesterName: f.responsavel } : {},
    f.local ? NENHUM : {}, // requisição não tem unidade
    f.situacao === "atrasado"
      ? { neededBy: { lt: agora } }
      : f.situacao === "urgente"
        ? { priority: { in: ["urgente", "alta"] } }
        : f.situacao
          ? NENHUM
          : {},
  ];
}
const EM_TRANSITO = ["enviado", "confirmado", "parcial"];
function recortePed(f: FiltrosQuadro, agora: Date): Prisma.PurchaseOrderWhereInput[] {
  return [
    f.responsavel ? { createdByName: f.responsavel } : {},
    f.local ? { deliveryLocationId: f.local } : {},
    f.situacao === "atrasado" ? { expectedDate: { lt: agora }, status: { in: EM_TRANSITO } } : f.situacao ? NENHUM : {},
  ];
}
async function recorteNota(org: string, f: FiltrosQuadro): Promise<Prisma.ImportedInvoiceWhereInput[]> {
  // A nota não guarda unidade: vale a do pedido a que ela está ligada.
  const doLocal = f.local
    ? await prisma.purchaseOrder.findMany({ where: { organizationId: org, deliveryLocationId: f.local }, select: { id: true } })
    : null;
  return [
    f.responsavel ? { conferidoPor: f.responsavel } : {},
    doLocal ? { orderId: { in: doLocal.map((o) => o.id) } } : {},
    f.situacao === "divergencia"
      ? { OR: [{ divergencias: { gt: 0 } }, { bloqueada: true }, { situacao: "cancelada" }] }
      : f.situacao === "sem_fornecedor"
        ? { supplierId: null }
        : f.situacao === "sem_pedido"
          ? { orderId: null, modelo: { not: "57" } }
          : f.situacao
            ? NENHUM
            : {},
  ];
}

/** Contadores da faixa "precisa de atenção" — da empresa toda, sem filtros. */
export async function getPendenciasCompras(org: string) {
  const agora = new Date();
  const abertas = { organizationId: org, etapa: { in: ["faturado", "recebido"] } };
  const [atrasados, aprovar, divergencias, semFornecedor] = await Promise.all([
    prisma.purchaseOrder.count({ where: { organizationId: org, status: { in: EM_TRANSITO }, expectedDate: { lt: agora } } }),
    prisma.purchaseOrder.count({ where: { organizationId: org, status: "aguardando_aprovacao" } }),
    prisma.importedInvoice.count({
      where: { ...abertas, OR: [{ divergencias: { gt: 0 } }, { bloqueada: true }, { situacao: "cancelada" }] },
    }),
    prisma.importedInvoice.count({ where: { ...abertas, supplierId: null } }),
  ]);
  return { atrasados, aprovar, divergencias, semFornecedor };
}

const POR_COLUNA = 30;
const dia = (d: Date) =>
  d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "2-digit" });
function primeiroVencimento(dups: unknown): string | null {
  if (!Array.isArray(dups)) return null;
  const v = (dups as { venc?: string }[])
    .map((d) => d.venc ?? "")
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x))
    .sort()[0];
  return v ? `${v.slice(8)}/${v.slice(5, 7)}/${v.slice(2, 4)}` : null;
}
const cnpjFmt = (c: string) =>
  c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : c;

export function periodo(f: FiltrosQuadro) {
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
  const comProduto = f.produto ? { items: { some: { productId: f.produto } } } : {};
  const pula = (id: ColunaId) => (f.etapa === id ? Math.max(0, Math.trunc(f.pagina ?? 1) - 1) * POR_COLUNA : 0);

  const recNota = await recorteNota(org, f);

  const whereReq: Prisma.PurchaseRequisitionWhereInput = {
    AND: recorteReq(f, agora),
    organizationId: org,
    status: { in: ["aberta", "em_aprovacao", "aprovada"] },
    ...(f.fornecedor ? { suggestedSupplierId: f.fornecedor } : {}),
    ...(f.centro ? { costCenterId: f.centro } : {}),
    ...comProduto,
    ...(criado ? { createdAt: criado } : {}),
    ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { requesterName: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const basePed = (status: string[]): Prisma.PurchaseOrderWhereInput => ({
    AND: recortePed(f, agora),
    organizationId: org,
    status: { in: status },
    ...(f.fornecedor ? { supplierId: f.fornecedor } : {}),
    ...(f.centro ? { costCenterId: f.centro } : {}),
    ...comProduto,
    ...(criado ? { createdAt: criado } : {}),
    ...(q
      ? {
          OR: [
            { supplier: { name: { contains: q, mode: "insensitive" } } },
            ...(qd ? [{ supplier: { cnpj: { contains: qd } } }] : []),
            { id: { endsWith: q.toLowerCase().replace(/^pc-/, "") } },
            { createdByName: { contains: q, mode: "insensitive" } },
          ],
        }
      : {}),
  });
  const baseNota = (etapa: string): Prisma.ImportedInvoiceWhereInput => ({
    AND: recNota,
    organizationId: org,
    etapa,
    ...(f.fornecedor ? { supplierId: f.fornecedor } : {}),
    ...(f.centro ? { costCenterId: f.centro } : {}),
    ...comProduto,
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

  // Ordem escolhida na tabela; sem escolha, o mais recente primeiro.
  const dir = f.dir === "asc" ? ("asc" as const) : ("desc" as const);
  const oReq = f.ord === "valor" ? { estimatedTotal: dir } : f.ord === "nome" ? { requesterName: dir } : { createdAt: f.ord === "data" ? dir : ("desc" as const) };
  const oPed = f.ord === "valor" ? { total: dir } : f.ord === "nome" ? { supplier: { name: dir } } : { createdAt: f.ord === "data" ? dir : ("desc" as const) };
  const oNota = (padrao: Prisma.ImportedInvoiceOrderByWithRelationInput): Prisma.ImportedInvoiceOrderByWithRelationInput =>
    f.ord === "valor" ? { total: dir } : f.ord === "nome" ? { emitNome: dir } : f.ord === "data" ? { dhEmi: dir } : padrao;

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
    prisma.purchaseRequisition.findMany({ where: whereReq, orderBy: [oReq, { id: "desc" }], skip: pula("requisicao"), take: POR_COLUNA, include: { _count: { select: { items: true } } } }),
    prisma.purchaseOrder.count({ where: wPed }),
    prisma.purchaseOrder.findMany({ where: wPed, orderBy: [oPed, { id: "desc" }], skip: pula("pedido"), take: POR_COLUNA, include: incluiPedido }),
    prisma.purchaseOrder.count({ where: wApr }),
    prisma.purchaseOrder.findMany({ where: wApr, orderBy: [oPed, { id: "desc" }], skip: pula("aprovacao"), take: POR_COLUNA, include: incluiPedido }),
    prisma.importedInvoice.count({ where: wFat }),
    prisma.importedInvoice.findMany({ where: wFat, orderBy: [oNota({ dhEmi: "desc" }), { id: "desc" }], skip: pula("faturado"), take: POR_COLUNA, include: incluiNota }),
    prisma.importedInvoice.count({ where: wRec }),
    prisma.importedInvoice.findMany({ where: wRec, orderBy: [oNota({ recebidoEm: "desc" }), { id: "desc" }], skip: pula("recebido"), take: POR_COLUNA, include: incluiNota }),
    prisma.importedInvoice.count({ where: wConf }),
    prisma.importedInvoice.findMany({ where: wConf, orderBy: [oNota({ conferidoEm: "desc" }), { id: "desc" }], skip: pula("conferido"), take: POR_COLUNA, include: incluiNota }),
    prisma.purchaseRequisition.aggregate({ where: whereReq, _sum: { estimatedTotal: true } }),
    prisma.purchaseOrder.aggregate({ where: wPed, _sum: { total: true } }),
    prisma.purchaseOrder.aggregate({ where: wApr, _sum: { total: true } }),
    prisma.importedInvoice.aggregate({ where: wFat, _sum: { total: true } }),
    prisma.importedInvoice.aggregate({ where: wRec, _sum: { total: true } }),
    prisma.importedInvoice.aggregate({ where: wConf, _sum: { total: true } }),
  ]);

  // Faturado em parte: nota do pedido que ainda não foi conferida.
  const idsPed = [...peds, ...aprs].map((o) => o.id);
  const comNota = idsPed.length
    ? await prisma.importedInvoice.groupBy({
        by: ["orderId"],
        where: { organizationId: org, orderId: { in: idsPed }, etapa: { in: ["faturado", "recebido"] } },
        _count: true,
      })
    : [];
  const notasDoPedido = new Map(comNota.map((n) => [n.orderId, n._count]));

  const base = `/espaco/${slug}/m`;
  const cartaoPedido = (o: (typeof peds)[number]): Cartao => {
    const alertas: Cartao["alertas"] = [];
    if (o.expectedDate && o.expectedDate < agora && ["enviado", "confirmado", "parcial"].includes(o.status))
      alertas.push({ tom: "erro", texto: "Entrega atrasada" });
    if (o.status === "parcial") alertas.push({ tom: "aviso", texto: "Recebido em parte — saldo pendente" });
    if (o.status === "aguardando_aprovacao") alertas.push({ tom: "info", texto: "Aguardando aprovação" });
    const nNotas = notasDoPedido.get(o.id);
    if (nNotas) alertas.push({ tom: "info", texto: `Faturado: ${nNotas} nota(s) a conferir` });
    const reenviar =
      o.status === "reprovado" ||
      (o.status === "aberto" && cfg.exigeAprovacao && !o.approvedAt &&
        (money(o.total) > cfg.autoAprovarAte || cfg.centrosObrigatorios.length + cfg.categoriasObrigatorias.length > 0));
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
      responsavel: o.createdByName,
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
    const doc = n.origem === "manual" ? "Nota manual" : n.modelo === "57" ? "CT-e" : n.modelo === "65" ? "NFC-e" : "NF-e";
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
      vencimento: primeiroVencimento(n.duplicatas),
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
        previsao: r.neededBy ? dia(r.neededBy) : null,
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
