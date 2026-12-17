/**
 * Regras PURAS de compras (D65) — sem banco, sem rede.
 *
 *  - leitura dos totais, itens e duplicatas do XML da NF-e de entrada;
 *  - conferência a três vias: pedido × nota × recebido, com tolerâncias;
 *  - decisão de aprovação de pedido pela política da empresa;
 *  - sugestão do pedido que corresponde a uma nota;
 *  - custo médio.
 *
 * São as decisões que dão prejuízo quando erram em silêncio: aceitar nota
 * com preço acima do combinado, dar entrada no que não chegou, pagar duas
 * vezes. Por isso ficam aqui, testadas sem mock.
 */

const digits = (s: string) => (s ?? "").replace(/\D/g, "");
const tag = (xml: string, name: string): string | null => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1].trim() : null;
};
const num = (v: string | null) => {
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) ? n : 0;
};
/** Centavos inteiros. */
export const cents = (reais: number) => Math.round((Number(reais) || 0) * 100);

// ---------------------------------------------------------------------------
// XML da NF-e de entrada
// ---------------------------------------------------------------------------

export interface NotaTotais {
  vProd: number;
  vFrete: number;
  vDesc: number;
  /** IPI + ICMS-ST: os impostos que SOMAM ao total da nota. */
  vImpostos: number;
  vNF: number;
}

export interface Duplicata {
  n: string;
  venc: string; // AAAA-MM-DD
  valor: number;
}

export interface NotaItem {
  nItem: number;
  cProd: string;
  ean: string;
  ncm: string;
  name: string;
  unit: string;
  qty: number;
  unitCost: number;
  total: number;
  /** Rastreabilidade (<rastro>): lote e validade, quando a nota traz. */
  lote: string;
  validade: string | null; // AAAA-MM-DD
}

export function lerTotais(xml: string): NotaTotais {
  const t = tag(xml, "ICMSTot") ?? "";
  return {
    vProd: num(tag(t, "vProd")),
    vFrete: num(tag(t, "vFrete")),
    vDesc: num(tag(t, "vDesc")),
    vImpostos:
      Math.round((num(tag(t, "vIPI")) + num(tag(t, "vST")) + num(tag(t, "vFCPST"))) * 100) / 100,
    vNF: num(tag(t, "vNF")),
  };
}

export function lerDuplicatas(xml: string): Duplicata[] {
  const cobr = tag(xml, "cobr") ?? "";
  const dups = cobr.match(/<dup\b[^>]*>[\s\S]*?<\/dup>/gi) ?? [];
  return dups
    .map((d) => ({
      n: (tag(d, "nDup") ?? "").trim(),
      venc: (tag(d, "dVenc") ?? "").slice(0, 10),
      valor: num(tag(d, "vDup")),
    }))
    .filter((d) => d.valor > 0 && /^\d{4}-\d{2}-\d{2}$/.test(d.venc));
}

export function lerItens(xml: string): NotaItem[] {
  const dets = xml.match(/<det\b[^>]*>[\s\S]*?<\/det>/gi) ?? [];
  const out: NotaItem[] = [];
  dets.forEach((det, i) => {
    const prod = tag(det, "prod");
    if (!prod) return;
    const name = (tag(prod, "xProd") ?? "").trim();
    if (!name) return;
    const nAttr = det.match(/nItem\s*=\s*"(\d+)"/i);
    let ean = digits(tag(prod, "cEAN") ?? "");
    if (!/^\d{8,14}$/.test(ean)) ean = "";
    const qty = num(tag(prod, "qCom"));
    const unitCost = num(tag(prod, "vUnCom"));
    const rastro = tag(prod, "rastro") ?? "";
    const dVal = (tag(rastro, "dVal") ?? "").slice(0, 10);
    out.push({
      nItem: nAttr ? Number(nAttr[1]) : i + 1,
      cProd: (tag(prod, "cProd") ?? "").trim().slice(0, 60),
      ean,
      ncm: digits(tag(prod, "NCM") ?? "").slice(0, 8),
      name: name.slice(0, 160),
      unit: (tag(prod, "uCom") ?? "UN").trim().toUpperCase().slice(0, 6),
      qty,
      unitCost,
      total: num(tag(prod, "vProd")) || Math.round(qty * unitCost * 100) / 100,
      lote: (tag(rastro, "nLote") ?? "").trim().slice(0, 60),
      validade: /^\d{4}-\d{2}-\d{2}$/.test(dVal) ? dVal : null,
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Conferência pedido × nota × recebido
// ---------------------------------------------------------------------------

export interface Tolerancias {
  /** pontos-base: 100 = 1% */
  qtdBps: number;
  valorBps: number;
  bloquearQtd: boolean;
  bloquearValor: boolean;
}

export interface ItemPedido {
  orderItemId: string;
  productId: string | null;
  name: string;
  /** Saldo do pedido ainda não recebido. */
  qtyAberta: number;
  unitCost: number;
}

export interface ItemConferencia {
  id: string;
  productId: string | null;
  name: string;
  qtyNota: number;
  unitCost: number;
  qtyRecebida: number;
  avaria: number;
}

export type TipoDivergencia =
  | "sem_vinculo"
  | "fora_do_pedido"
  | "nao_faturado"
  | "qtd_nota_pedido"
  | "preco_nota_pedido"
  | "faltante"
  | "excedente"
  | "avaria"
  | "frete"
  | "desconto"
  | "condicao_pagamento";

export interface Divergencia {
  tipo: TipoDivergencia;
  item?: string;
  detalhe: string;
  bloqueia: boolean;
}

const dentro = (a: number, b: number, bps: number) => {
  if (a === b) return true;
  const base = Math.max(Math.abs(b), 1e-9);
  return (Math.abs(a - b) / base) * 10_000 <= bps;
};

const fmt = (n: number) =>
  n.toLocaleString("pt-BR", { maximumFractionDigits: 4 });
const brl = (n: number) =>
  n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Prazos em dias de uma condição escrita à mão: "30/60 dias" → [30, 60],
 * "à vista" → [0]. Texto que não dá para entender → null (não se compara).
 */
export function prazosDaCondicao(texto: string): number[] | null {
  const t = (texto ?? "").toLowerCase().replace(/\d+([.,]\d+)?\s*%/g, " ").replace(/\d+\s*(x|vezes|parcelas?)(?![a-z])/g, " ");
  const n = (t.match(/\d+/g) ?? []).map(Number).filter((d) => d <= 720);
  if (n.length) return /dia|ddl|\//.test(t) || /^[\s\d,;e+-]+$/.test(t) ? n.sort((a, b) => a - b) : null;
  return /vista/.test(t) ? [0] : null;
}

/** A nota cobra ANTES do combinado, ou em menos parcelas? (3 dias de folga) */
function condicaoPior(condicao: string, emissao: string, duplicatas: Duplicata[]): string | null {
  const prazos = prazosDaCondicao(condicao);
  if (!prazos || !duplicatas.length) return null;
  const base = new Date(`${emissao}T12:00:00Z`).getTime();
  const dias = duplicatas
    .map((d) => Math.round((new Date(`${d.venc}T12:00:00Z`).getTime() - base) / 864e5))
    .sort((a, b) => a - b);
  if (dias.some((d) => !Number.isFinite(d))) return null;
  const pior = dias.length < prazos.length || prazos.some((p, i) => dias[i] < p - 3);
  return pior ? `Combinado ${condicao.trim()}; a nota vence em ${dias.join("/")} dia(s).` : null;
}

/**
 * Compara as três fontes. Sem pedido, só nota × recebido e vínculo de
 * produto. Devolve TODAS as divergências; `bloqueia` diz quais impedem
 * concluir (pelas regras da empresa).
 */
export function conferir(input: {
  itens: ItemConferencia[];
  pedido?: {
    itens: ItemPedido[];
    frete: number;
    desconto: number;
    condicao?: string;
  } | null;
  nota: { frete: number; desconto: number; emissao?: string; duplicatas?: Duplicata[] };
  tol: Tolerancias;
}): Divergencia[] {
  const { itens, pedido, nota, tol } = input;
  const out: Divergencia[] = [];

  for (const it of itens) {
    // Sem produto interno não há em que dar entrada: sempre bloqueia.
    if (!it.productId)
      out.push({
        tipo: "sem_vinculo",
        item: it.name,
        detalhe: "Item da nota sem produto do cadastro vinculado.",
        bloqueia: true,
      });

    // Nota × recebido (físico)
    const liquido = it.qtyRecebida;
    if (!dentro(liquido, it.qtyNota, tol.qtdBps)) {
      const faltou = liquido < it.qtyNota;
      out.push({
        tipo: faltou ? "faltante" : "excedente",
        item: it.name,
        detalhe: `Nota ${fmt(it.qtyNota)}, recebido ${fmt(liquido)}.`,
        bloqueia: tol.bloquearQtd,
      });
    }
    if (it.avaria > 0)
      out.push({
        tipo: "avaria",
        item: it.name,
        detalhe: `${fmt(it.avaria)} com avaria (não entram no estoque).`,
        bloqueia: false,
      });
  }

  if (pedido) {
    const doPedido = new Map(
      pedido.itens.filter((p) => p.productId).map((p) => [p.productId!, p]),
    );
    const faturados = new Set<string>();
    // Mesma mercadoria em várias linhas da nota soma antes de comparar.
    const porProduto = new Map<string, { qty: number; valor: number; name: string }>();
    for (const it of itens) {
      if (!it.productId) continue;
      const cur = porProduto.get(it.productId) ?? { qty: 0, valor: 0, name: it.name };
      cur.qty += it.qtyNota;
      cur.valor += it.qtyNota * it.unitCost;
      porProduto.set(it.productId, cur);
    }
    for (const [productId, n] of porProduto) {
      const p = doPedido.get(productId);
      if (!p) {
        out.push({
          tipo: "fora_do_pedido",
          item: n.name,
          detalhe: "Produto faturado que não está no pedido.",
          bloqueia: tol.bloquearQtd,
        });
        continue;
      }
      faturados.add(productId);
      if (!dentro(n.qty, p.qtyAberta, tol.qtdBps) && n.qty > p.qtyAberta)
        out.push({
          tipo: "qtd_nota_pedido",
          item: n.name,
          detalhe: `Pedido em aberto ${fmt(p.qtyAberta)}, nota ${fmt(n.qty)}.`,
          bloqueia: tol.bloquearQtd,
        });
      const unitNota = n.qty > 0 ? n.valor / n.qty : 0;
      if (unitNota > p.unitCost && !dentro(unitNota, p.unitCost, tol.valorBps))
        out.push({
          tipo: "preco_nota_pedido",
          item: n.name,
          detalhe: `Pedido ${brl(p.unitCost)}/un, nota ${brl(unitNota)}/un.`,
          bloqueia: tol.bloquearValor,
        });
    }
    for (const p of pedido.itens)
      if (p.productId && p.qtyAberta > 0 && !faturados.has(p.productId))
        out.push({
          tipo: "nao_faturado",
          item: p.name,
          detalhe: `Item do pedido não veio nesta nota (${fmt(p.qtyAberta)} em aberto).`,
          bloqueia: false, // entrega parcial é normal: fica saldo no pedido
        });
    if (nota.frete > pedido.frete && !dentro(nota.frete, pedido.frete, tol.valorBps))
      out.push({
        tipo: "frete",
        detalhe: `Frete do pedido ${brl(pedido.frete)}, da nota ${brl(nota.frete)}.`,
        bloqueia: tol.bloquearValor,
      });
    if (nota.desconto < pedido.desconto && !dentro(nota.desconto, pedido.desconto, tol.valorBps))
      out.push({
        tipo: "desconto",
        detalhe: `Desconto combinado ${brl(pedido.desconto)}, na nota ${brl(nota.desconto)}.`,
        bloqueia: tol.bloquearValor,
      });
    // Só avisa: vencimento se negocia, e a mercadoria não espera por isso.
    const cond = condicaoPior(pedido.condicao ?? "", nota.emissao ?? "", nota.duplicatas ?? []);
    if (cond) out.push({ tipo: "condicao_pagamento", detalhe: cond, bloqueia: false });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Aprovação de pedido
// ---------------------------------------------------------------------------

export interface PoliticaAprovacao {
  exigeAprovacao: boolean;
  autoAprovarAte: number;
  aprovacoesNecessarias: number;
}

export interface Decisao {
  decisao: string; // aprovado | reprovado | ajuste | automatico
  approverId: string | null;
  createdAt: Date;
}

export type EstadoAprovacao =
  | "dispensada"
  | "automatica"
  | "pendente"
  | "aprovada"
  | "reprovada";

/**
 * Estado da aprovação de um pedido. Só conta decisões feitas DEPOIS do último
 * "ajuste" (pedido alterado volta a precisar de aprovação), e cada aprovador
 * conta uma vez.
 */
export function estadoAprovacao(
  total: number,
  pol: PoliticaAprovacao,
  decisoes: Decisao[],
): EstadoAprovacao {
  if (!pol.exigeAprovacao) return "dispensada";
  if (pol.autoAprovarAte > 0 && cents(total) <= cents(pol.autoAprovarAte))
    return "automatica";
  const ordenadas = [...decisoes].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const ultimoAjuste = ordenadas.map((d) => d.decisao).lastIndexOf("ajuste");
  const validas = ordenadas.slice(ultimoAjuste + 1);
  if (validas.some((d) => d.decisao === "reprovado")) return "reprovada";
  const aprovadores = new Set(
    validas.filter((d) => d.decisao === "aprovado").map((d) => d.approverId ?? ""),
  );
  return aprovadores.size >= Math.max(1, pol.aprovacoesNecessarias)
    ? "aprovada"
    : "pendente";
}

/** O aprovador pode aprovar este valor? (limite 0 = sem limite) */
export function aprovadorCobre(limite: number, total: number): boolean {
  return limite <= 0 || cents(total) <= cents(limite);
}

// ---------------------------------------------------------------------------
// Sugestão de pedido para uma nota
// ---------------------------------------------------------------------------

export interface PedidoCandidato {
  id: string;
  total: number;
  produtos: string[];
  createdAt: Date;
}

/**
 * Pontua pedidos do MESMO fornecedor para a nota: sobreposição de produtos e
 * proximidade do valor. Devolve o melhor só se ele for convincente — sugestão
 * errada é pior que nenhuma (o usuário vincula à mão).
 */
export function sugerirPedido(
  nota: { total: number; produtos: string[] },
  candidatos: PedidoCandidato[],
): { id: string; score: number } | null {
  let melhor: { id: string; score: number } | null = null;
  const prodNota = new Set(nota.produtos);
  for (const c of candidatos) {
    const prodPed = new Set(c.produtos);
    const comuns = [...prodNota].filter((p) => prodPed.has(p)).length;
    const uniao = new Set([...prodNota, ...prodPed]).size || 1;
    const sobreposicao = comuns / uniao; // 0..1
    const diff = c.total > 0 ? Math.abs(nota.total - c.total) / c.total : 1;
    const valor = Math.max(0, 1 - diff); // 1 = mesmo valor
    const score = Math.round((sobreposicao * 0.6 + valor * 0.4) * 100);
    if (!melhor || score > melhor.score) melhor = { id: c.id, score };
  }
  return melhor && melhor.score >= 60 ? melhor : null;
}

// ---------------------------------------------------------------------------
// Custo médio
// ---------------------------------------------------------------------------

/**
 * Unidades que ESTE recebimento ainda precisa cobrar, quando uma nota do mesmo
 * pedido já gerou título por `faturado` unidades (nota lançada só no
 * financeiro, ou item avariado que o fornecedor repõe). O que a nota já cobrou
 * e ainda não tinha entrado não é cobrado outra vez.
 */
export function unidadesACobrar(entrouAntes: number, qtd: number, faturado: number): number {
  return Math.max(0, entrouAntes + qtd - faturado) - Math.max(0, entrouAntes - faturado);
}

/**
 * Custo médio ponderado depois de uma entrada. Estoque anterior negativo ou
 * zero não pesa (o custo passa a ser o da entrada).
 */
export function custoMedio(
  saldoAntes: number,
  custoAntes: number,
  qtdEntrada: number,
  custoEntrada: number,
): number {
  if (qtdEntrada <= 0) return Math.round(custoAntes * 100) / 100;
  if (saldoAntes <= 0 || custoAntes <= 0) return Math.round(custoEntrada * 100) / 100;
  const v = (saldoAntes * custoAntes + qtdEntrada * custoEntrada) / (saldoAntes + qtdEntrada);
  return Math.round(v * 100) / 100;
}
