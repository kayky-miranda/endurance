import "server-only";
import { prisma } from "@/lib/db";
import { gravarDocumentoFiscal } from "./fiscal-archive";
import { money } from "./money";
import { T } from "./sql";
import { documentoCusta, registrarDocumentoFiscal } from "./fiscal-quota";
import { resolvePlanContext } from "./plan-limits";
import { PAGE_SIZE, clampPage, pageMeta, type PageMeta } from "./pagination";
import {
  buildAccessKey,
  buildQrCode,
  buildNfceXml,
  buildProtocolo,
  randomCNF,
} from "./fiscal";
import {
  resolveFiscalProvider,
  type FiscalAmbiente,
  type FiscalProvider,
  type NfceEmitInput,
  type NfceEmitItem,
} from "./fiscal-provider";
import {
  cancelWindowLabel,
  cancelWindowMinutes,
  withinCancelWindow,
} from "./fiscal-cancel-window";
import { checkNfceDestinatario } from "./nfce-destinatario";
import { docDaNota } from "./fiscal-emission-rules";
import {
  blockingForEmission,
  evaluateReadiness,
  overallStatus,
  type EstablishmentSnapshot,
} from "./fiscal-readiness";
import { icmsCodigo, type TaxConfig } from "./tax-defaults";
import { fetchXmlContent } from "./fiscal-xml";
import { logger } from "@/lib/logger";
import { inicioDoDiaReal, inicioDoMesReal } from "./scheduling";
import type { Prisma } from "@prisma/client";

export interface FiscalConfigView {
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string;
  ie: string;
  crt: string;
  uf: string;
  cMun: string;
  municipio: string;
  serie: number;
  proxNumero: number;
  ambiente: string;
  cscId: string;
  csc: string;
  provider: string;
  defaultNcm: string;
  configured: boolean;
  /** Validade do certificado A1 no provedor (ISO) — null se não houver. */
  certValidoAte: string | null;
  /** A empresa já tem token próprio no provedor (emissão real habilitada). */
  certHabilitado: boolean;
}

/**
 * Lê a config fiscal; cria uma padrão (a partir da org) se ainda não existir.
 *
 * UPSERT e não "ler, depois criar": duas chamadas concorrentes encontravam a
 * linha ausente e ambas tentavam criar, estourando a unicidade de
 * `organizationId`. Não era hipótese — a própria tela do estabelecimento carrega
 * o cadastro e a prontidão em `Promise.all`, e as duas passam por aqui. Quebrava
 * na PRIMEIRA visita de cada cliente, justamente quando a linha ainda não existe.
 */
export async function ensureFiscalConfig(org: string) {
  const existing = await prisma.fiscalConfig.findUnique({
    where: { organizationId: org },
  });
  if (existing) return existing;

  const o = await prisma.organization.findUnique({ where: { id: org } });
  return prisma.fiscalConfig.upsert({
    where: { organizationId: org },
    create: {
      organizationId: org,
      razaoSocial: o?.name ?? "",
      nomeFantasia: o?.name ?? "",
      uf: (o?.state || "SP").toUpperCase().slice(0, 2),
      municipio: o?.city ?? "",
    },
    // Vazio de propósito: quem chegou depois na corrida só quer a linha que o
    // outro criou, sem sobrescrever nada.
    update: {},
  });
}

export async function getFiscalConfigView(
  org: string,
): Promise<FiscalConfigView> {
  return toConfigView(await ensureFiscalConfig(org));
}

function toConfigView(c: FiscalCfg): FiscalConfigView {
  return {
    cnpj: c.cnpj,
    razaoSocial: c.razaoSocial,
    nomeFantasia: c.nomeFantasia,
    ie: c.ie,
    crt: c.crt,
    uf: c.uf,
    cMun: c.cMun,
    municipio: c.municipio,
    serie: c.serie,
    proxNumero: c.proxNumero,
    ambiente: c.ambiente,
    cscId: c.cscId,
    csc: c.csc,
    provider: c.provider,
    defaultNcm: c.defaultNcm,
    configured: Boolean(c.cnpj && c.razaoSocial),
    certValidoAte: c.certValidoAte ? c.certValidoAte.toISOString() : null,
    certHabilitado: Boolean(c.focusTokenProducao || c.focusTokenHomologacao),
  };
}

export type EmitResult =
  | {
      ok: true;
      docId: string;
      chave: string;
      numero: number;
      /**
       * Recado sobre a cota de documentos do plano, quando vale dizer algo.
       * Vem junto do sucesso de propósito: a nota foi emitida, e avisar numa
       * tela separada faria o cliente descobrir o excedente só na fatura.
       */
      avisoCota?: string;
    }
  | {
      ok: false;
      error: string;
      /**
       * A falha é TRANSITÓRIA (provedor/SEFAZ fora, ainda processando, gravação
       * local falhou depois de autorizar) — tentar de novo com a mesma
       * referência é seguro e é o certo. Ausente = precisa de ação humana
       * (rejeição, cadastro incompleto). Ver fiscal-emission-rules.ts.
       */
      retry?: boolean;
    };

/** Opções de emissão — usadas pela fila de emissão no ato da venda (D63). */
export interface EmitOptions {
  /**
   * Referência idempotente no provedor. Padrão: o id da venda. Reemissão
   * depois de cancelamento usa outra (a antiga existe lá como cancelada).
   */
  ref?: string;
  /** Injeção de rede para testes/verificadores. */
  fetchImpl?: typeof fetch;
}

const PAY_LABEL: Record<string, string> = {
  dinheiro: "Dinheiro",
  credito: "Crédito",
  prazo: "A prazo",
  debito: "Débito",
  pix: "Pix",
};

type SaleWithRelations = Prisma.SaleGetPayload<{
  include: { items: true; payments: true; customer: true; fiscalDoc: true };
}>;
type FiscalCfg = Awaited<ReturnType<typeof ensureFiscalConfig>>;

/**
 * Emite a NFC-e de uma venda. Despacha entre:
 *  - emissão REAL via provedor homologado (cfg.provider = "focusnfe"); ou
 *  - emissão SIMULADA (protótipo), quando nenhum provedor está configurado.
 * Idempotente: se a venda já tem documento ativo, retorna o existente.
 */
export async function emitNfce(
  org: string,
  saleId: string,
  opts: EmitOptions = {},
): Promise<EmitResult> {
  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    include: { items: true, payments: true, customer: true, fiscalDoc: true },
  });
  if (!sale || sale.organizationId !== org)
    return { ok: false, error: "Venda não encontrada." };
  // Venda cancelada não tem nota (D64).
  if (sale.canceledAt)
    return { ok: false, error: "Venda cancelada — não há nota a emitir." };
  if (sale.fiscalDoc && sale.fiscalDoc.status !== "cancelada")
    return {
      ok: true,
      docId: sale.fiscalDoc.id,
      chave: sale.fiscalDoc.chave,
      numero: sale.fiscalDoc.numero,
    };

  const cfg = await ensureFiscalConfig(org);

  // Destinatário pessoa jurídica: a SEFAZ recusa NFC-e desde jan/2026. A
  // checagem fica ANTES do despacho para valer nos dois caminhos (simulado e
  // provedor real) — na simulação ela também importa, senão a homologação
  // ensinaria um fluxo que quebra no primeiro dia de produção.
  //
  // O documento da nota é o "CPF na nota?" digitado no caixa, quando houver;
  // senão o do cadastro do cliente.
  const docNota = docDaNota(sale.consumerDoc, sale.customer?.document);
  const dest = checkNfceDestinatario(docNota);
  if (!dest.ok) return { ok: false, error: dest.error! };

  const resolution = resolveFiscalProvider(cfg, { fetchImpl: opts.fetchImpl });
  if (resolution.kind === "error")
    return { ok: false, error: resolution.error };

  // GATE DE PRONTIDÃO — a mesma lista que o checklist da tela mostra.
  //
  // Antes eram duas fontes de verdade: a tela dizia "nenhuma nota sai" e aqui
  // só se conferia CNPJ e razão social, então a nota saía — consumindo número
  // fiscal, com status "autorizada" e QR Code assinado sobre um CSC vazio.
  // Recusar aqui é o que faz o aviso da tela significar alguma coisa.
  const faltando = blockingForEmission(toSnapshot(cfg), "nfce", {
    simulated: resolution.kind === "simulate",
  });
  if (faltando.length)
    return {
      ok: false,
      // Diz o que falta E ONDE resolver. Antes a primeira recusa de todas era
      // um "Complete os dados fiscais" genérico, e o cliente perguntava "onde
      // faço isso?" — a tela existe, mas nada apontava para ela.
      error: `Complete o cadastro do estabelecimento antes de emitir. Falta: ${faltando
        .map((f) => f.label)
        .join(", ")}. Resolva em Administração › Estabelecimento.`,
    };

  if (resolution.kind === "provider")
    return emitNfceViaProvider(
      org,
      sale,
      cfg,
      resolution.ambiente,
      resolution.provider,
      opts.ref ?? sale.id,
    );
  return emitNfceSimulated(org, sale, cfg);
}

/** Emissão real via provedor: o provedor assina/transmite e devolve a chave. */
/** Item de venda com o mínimo necessário para montar a linha fiscal. */
interface SaleLineLike {
  productId: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
}
interface ProductFiscal {
  id: string;
  ncm: string;
  unit: string;
}

/**
 * Resolve NCM e unidade de cada item da nota (função pura, testável).
 * Regra: usa o NCM do PRODUTO (8 díg.) quando houver; senão o NCM padrão da
 * empresa. A unidade vem do produto (fallback "UN"). Coleta em `semNcm` os
 * itens que ficaram sem NCM válido, para o chamador bloquear a emissão.
 */
export function resolveNfceItems(
  items: SaleLineLike[],
  products: ProductFiscal[],
  companyDefaultNcm: string,
  cfopPadrao = "5102",
): { itens: NfceEmitItem[]; semNcm: string[] } {
  const defaultNcm = (companyDefaultNcm ?? "").replace(/\D/g, "");
  const byId = new Map(products.map((p) => [p.id, p]));
  const semNcm: string[] = [];

  const itens = items.map((it) => {
    const prod = it.productId ? byId.get(it.productId) : undefined;
    const prodNcm = (prod?.ncm ?? "").replace(/\D/g, "");
    const ncm = prodNcm.length === 8 ? prodNcm : defaultNcm;
    if (ncm.length !== 8) semNcm.push(it.name);
    return {
      codigo: it.productId ?? "",
      descricao: it.name,
      ncm,
      cfop: cfopPadrao,
      unidade: (prod?.unit || "un").toUpperCase(),
      quantidade: it.quantity,
      valorUnitario: it.unitPrice,
    };
  });

  return { itens, semNcm };
}

/** Recorte tributário da empresa para o emissor (mantém a regra pura). */
function taxConfigFrom(cfg: FiscalCfg): TaxConfig {
  return {
    cfopPadrao: cfg.cfopPadrao,
    icmsOrigem: cfg.icmsOrigem,
    csosn: cfg.csosn,
    cstIcms: cfg.cstIcms,
    pisSituacao: cfg.pisSituacao,
    cofinsSituacao: cfg.cofinsSituacao,
    finalidade: cfg.finalidade,
    consumidorFinal: cfg.consumidorFinal,
    presencaComprador: cfg.presencaComprador,
  };
}

async function emitNfceViaProvider(
  org: string,
  sale: SaleWithRelations,
  cfg: FiscalCfg,
  ambiente: FiscalAmbiente,
  provider: FiscalProvider,
  ref: string,
): Promise<EmitResult> {
  // Carrega os produtos das linhas para usar NCM e unidade REAIS de cada item;
  // o defaultNcm da empresa só entra como fallback quando o produto não tem NCM.
  const productIds = sale.items
    .map((it) => it.productId)
    .filter((id): id is string => Boolean(id));
  const products = productIds.length
    ? await prisma.product.findMany({
        where: { organizationId: org, id: { in: productIds } },
        select: { id: true, ncm: true, unit: true },
      })
    : [];

  const resolved = resolveNfceItems(
    sale.items.map((it) => ({
      productId: it.productId,
      name: it.name,
      quantity: it.quantity,
      unitPrice: money(it.unitPrice),
    })),
    products,
    cfg.defaultNcm,
    cfg.cfopPadrao,
  );

  // A SEFAZ valida o NCM (8 díg.) de cada item — bloqueia antes de transmitir
  // se algum item ficou sem NCM próprio E sem NCM padrão da empresa.
  if (resolved.semNcm.length)
    return {
      ok: false,
      error:
        `Sem NCM (8 dígitos) para: ${resolved.semNcm.join(", ")}. ` +
        "Defina o NCM no cadastro do produto ou configure o NCM padrão da empresa na aba Fiscal.",
    };
  const itens = resolved.itens;

  const emissao = new Date();
  const input: NfceEmitInput = {
    ref,
    ambiente,
    emissao,
    emit: { cnpj: cfg.cnpj, ie: cfg.ie, crt: cfg.crt, uf: cfg.uf },
    tributacao: taxConfigFrom(cfg),
    naturezaOperacao: cfg.naturezaOperacao,
    dest: destinatarioDaVenda(sale),
    itens,
    pagamentos: sale.payments.map((p) => ({
      metodo: p.method,
      valor: money(p.amount),
    })),
    subtotal: money(sale.subtotal),
    desconto: money(sale.discount),
    total: money(sale.total),
  };

  const r = await provider.emitNfce(input);
  if (r.status !== "autorizado") {
    const fallback =
      r.status === "processando"
        ? "Emissão em processamento na SEFAZ. Aguarde alguns instantes e tente novamente."
        : r.status === "rejeitado"
          ? "NFC-e rejeitada pela SEFAZ."
          : "Falha na emissão fiscal.";
    // Processando ou sem comunicação: a venda está certa e a mesma referência
    // pode ser reenviada (o provedor devolve o que já existe). Rejeição não:
    // repetir dá o mesmo erro.
    return {
      ok: false,
      error: r.mensagem ?? fallback,
      retry: r.status !== "rejeitado",
    };
  }
  if (!r.chave)
    return {
      ok: false,
      error: "O provedor autorizou a nota mas não retornou a chave de acesso.",
    };

  const numero = r.numero ?? 0;
  // Retenção legal: captura uma cópia própria do XML autorizado (best-effort).
  const xml = await fetchXmlContent(r.xmlUrl);
  if (!xml && r.xmlUrl)
    // `error`, não `warn`: a nota está autorizada na SEFAZ e a cópia legal de 5
    // anos NÃO existe do nosso lado. Falhar a emissão aqui seria pior — o
    // documento já saiu, e recusar a venda não o desfaz. Então segue, mas
    // registra como erro e guarda o endereço, para `recapturar-xml-fiscal.mts`
    // poder voltar depois. Antes isto era um aviso e o endereço era descartado:
    // o documento ficava sem cópia e sem como buscá-la.
    logger.error("NFC-e autorizada mas XML não pôde ser baixado do provedor", {
      org,
      saleId: sale.id,
      chave: r.chave,
      xmlUrlProvider: r.xmlUrl,
    });
  const data = {
    organizationId: org,
    saleId: sale.id,
    modelo: "65",
    serie: r.serie ?? cfg.serie,
    numero,
    chave: r.chave,
    status: "autorizada",
    ambiente: cfg.ambiente,
    protocolo: r.protocolo ?? "",
    qrCode: r.qrCodeUrl ?? "",
    xml,
    valorTotal: sale.total,
    provider: provider.id,
    providerRef: ref,
    danfeUrl: r.danfeUrl ?? "",
    xmlUrlProvider: r.xmlUrl ?? "",
    dataEmissao: emissao,
    dataAutorizacao: new Date(),
  };
  try {
    const doc = await gravarDocumentoFiscal(org, {
      where: { saleId: sale.id },
      create: data,
      update: { ...data, motivoCancel: "", dataCancel: null },
    });

    // Conta o documento na cota do plano. Só aqui, depois de gravado: antes
    // disso a nota pode não ter saído, e contar o que não foi transmitido
    // faria o cliente pagar excedente por uma emissão que falhou.
    //
    // Chegar neste ponto já significa documento NOVO — a função devolve o
    // existente lá em cima quando a venda já tem nota ativa.
    let avisoCota: string | undefined;
    if (documentoCusta(provider.id, cfg.ambiente)) {
      const ctx = await resolvePlanContext(org);
      const reg = await registrarDocumentoFiscal(org, ctx.plan);
      avisoCota = reg.aviso || undefined;
    }

    return { ok: true, docId: doc.id, chave: r.chave, numero, avisoCota };
  } catch {
    // A SEFAZ JÁ autorizou: a nota existe. Reenviar com a mesma referência
    // traz de volta o documento autorizado e grava de novo — por isso retry.
    return {
      ok: false,
      error: "Nota autorizada, mas a gravação local falhou. Reenviando.",
      retry: true,
    };
  }
}

/** Emissão simulada (protótipo): monta chave/QR/XML e marca como autorizada. */
async function emitNfceSimulated(
  org: string,
  sale: SaleWithRelations,
  cfg: FiscalCfg,
): Promise<EmitResult> {
  // Reserva o número da nota de forma atômica.
  const updated = await prisma.fiscalConfig.update({
    where: { organizationId: org },
    data: { proxNumero: { increment: 1 } },
  });
  const numero = updated.proxNumero - 1;

  const emissao = new Date();
  const chave = buildAccessKey({
    uf: cfg.uf,
    cnpj: cfg.cnpj,
    modelo: "65",
    serie: cfg.serie,
    numero,
    emissao,
    cNF: randomCNF(),
  });
  const qrCode = buildQrCode({
    chave,
    uf: cfg.uf,
    ambiente: cfg.ambiente,
    cscId: cfg.cscId,
    csc: cfg.csc,
  });
  const xml = buildNfceXml({
    chave,
    ambiente: cfg.ambiente,
    serie: cfg.serie,
    numero,
    emissao,
    // A simulação passa a refletir a tributação REAL da empresa: assim a
    // homologação ensina o mesmo leiaute que a produção vai exigir.
    tributacao: {
      cfopPadrao: cfg.cfopPadrao,
      icmsOrigem: cfg.icmsOrigem,
      csosn: cfg.csosn,
      cstIcms: cfg.cstIcms,
    },
    emit: {
      cnpj: cfg.cnpj,
      razaoSocial: cfg.razaoSocial,
      nomeFantasia: cfg.nomeFantasia,
      ie: cfg.ie,
      crt: cfg.crt,
      uf: cfg.uf,
      municipio: cfg.municipio,
      cMun: cfg.cMun,
    },
    dest: destinatarioDaVenda(sale),
    itens: sale.items.map((it) => ({
      nome: it.name,
      quantidade: it.quantity,
      valorUnit: money(it.unitPrice),
      codigo: it.productId ?? "",
    })),
    subtotal: money(sale.subtotal),
    desconto: money(sale.discount),
    total: money(sale.total),
    pagamentos: sale.payments.map((p) => ({
      metodo: p.method,
      valor: money(p.amount),
    })),
  });
  const protocolo = buildProtocolo(cfg.uf, emissao);

  try {
    const doc = await gravarDocumentoFiscal(org, {
      where: { saleId: sale.id },
      create: {
        organizationId: org,
        saleId: sale.id,
        modelo: "65",
        serie: cfg.serie,
        numero,
        chave,
        status: "autorizada",
        ambiente: cfg.ambiente,
        protocolo,
        qrCode,
        xml,
        valorTotal: sale.total,
        dataEmissao: emissao,
        dataAutorizacao: emissao,
      },
      update: {
        numero,
        chave,
        status: "autorizada",
        ambiente: cfg.ambiente,
        protocolo,
        qrCode,
        xml,
        valorTotal: sale.total,
        dataEmissao: emissao,
        dataAutorizacao: emissao,
        motivoCancel: "",
        dataCancel: null,
      },
    });
    return { ok: true, docId: doc.id, chave, numero };
  } catch {
    return { ok: false, error: "Falha ao gravar o documento fiscal." };
  }
}

/**
 * Destinatário da nota: o documento digitado no caixa tem precedência sobre o
 * cadastro do cliente. O nome só acompanha quando o documento É o do cliente —
 * pôr o nome do cadastro ao lado de outro CPF misturaria duas pessoas.
 */
function destinatarioDaVenda(
  sale: SaleWithRelations,
): { nome: string; doc: string } | null {
  const doc = docDaNota(sale.consumerDoc, sale.customer?.document);
  if (!doc) return null;
  const docCliente = (sale.customer?.document ?? "").replace(/\D/g, "");
  return { nome: docCliente === doc ? (sale.customer?.name ?? "") : "", doc };
}

export async function cancelNfce(
  org: string,
  docId: string,
  motivo: string,
): Promise<{ ok: boolean; error?: string }> {
  const doc = await prisma.fiscalDocument.findUnique({ where: { id: docId } });
  if (!doc || doc.organizationId !== org)
    return { ok: false, error: "Documento não encontrado." };
  if (doc.status === "cancelada") return { ok: true };
  const m = (motivo ?? "").trim();
  if (m.length < 15)
    return {
      ok: false,
      error: "A justificativa precisa ter ao menos 15 caracteres.",
    };

  // Documento emitido por provedor real: o cancelamento precisa passar pela
  // SEFAZ via provedor. Sem provedor disponível, não cancelamos localmente
  // (evita o documento ficar "cancelado" aqui e "autorizado" na SEFAZ).
  if (doc.provider === "focusnfe") {
    const cfg = await ensureFiscalConfig(org);
    const resolution = resolveFiscalProvider(cfg);
    if (resolution.kind !== "provider")
      return {
        ok: false,
        error:
          resolution.kind === "error"
            ? resolution.error
            : "Provedor fiscal indisponível para cancelar este documento.",
      };
    const c = await resolution.provider.cancelNfce(doc.providerRef, m);
    if (!c.ok) {
      // A recusa fora do prazo chegava como mensagem técnica do provedor, e o
      // operador não tinha como saber que a causa era o relógio. Explicamos a
      // causa provável e o caminho correto — sem esconder o retorno original.
      const foraDoPrazo = !withinCancelWindow(doc.modelo, doc.dataAutorizacao);
      const detalhe = c.mensagem ?? "Falha ao cancelar na SEFAZ.";
      return {
        ok: false,
        error: foraDoPrazo
          ? `${detalhe} O prazo de cancelamento (${cancelWindowMinutes(doc.modelo)} min após a autorização) já passou — nesse caso o caminho é emitir uma nota de devolução.`
          : detalhe,
      };
    }
  } else if (!withinCancelWindow(doc.modelo, doc.dataAutorizacao)) {
    // Documento SIMULADO: aqui a autoridade somos nós. Recusar fora do prazo
    // mantém a homologação fiel ao que vai acontecer em produção — deixar
    // cancelar uma semana depois ensinaria um hábito que falha no dia real.
    return {
      ok: false,
      error: `Prazo de cancelamento encerrado (${cancelWindowMinutes(doc.modelo)} min após a autorização). Em produção a SEFAZ recusaria — o caminho é emitir uma nota de devolução.`,
    };
  }

  await prisma.fiscalDocument.update({
    where: { id: docId },
    data: { status: "cancelada", motivoCancel: m, dataCancel: new Date() },
  });
  return { ok: true };
}

/**
 * Situação fiscal de uma venda na central. Junta o documento (verdade final:
 * autorizada/cancelada) com a fila de emissão (o que aconteceu antes dele).
 */
export type NfceRowStatus =
  | "autorizada"
  | "cancelada"
  | "processando"
  | "rejeitada"
  | "erro"
  | "pendente"
  | "sem_nota";

export interface NfceRow {
  saleId: string;
  docId: string | null;
  numero: number | null;
  status: NfceRowStatus;
  modelo: "65" | "55";
  chave: string | null;
  total: number;
  cliente: string;
  quando: string;
  /** Documento simulado (nunca transmitido à SEFAZ). */
  simulado: boolean;
  /** Ainda dentro do prazo de cancelamento? */
  podeCancelar: boolean;
  /** Texto do prazo para o operador — vazio quando não se aplica. */
  prazoCancelamento: string;
  /** Motivo da última falha (rejeição ou comunicação). */
  ultimoErro: string;
  tentativas: number;
  origem: string;
}

export interface NfceFiltros {
  /** Datas no formato AAAA-MM-DD (dia de Brasília). */
  de?: string;
  ate?: string;
  status?: string;
  /** Nome do cliente ou final do código da venda. */
  q?: string;
  modelo?: string;
  /** Uma venda específica (link "Ver na central fiscal" do PDV). */
  venda?: string;
}

export interface NfceOverview {
  config: FiscalConfigView;
  rows: NfceRow[];
  pageMeta: PageMeta;
  kpis: {
    autorizadasMes: number;
    valorMes: number;
    emitidasHoje: number;
    pendentes: number;
    /** Rejeitadas + sem comunicação: o que pede atenção. */
    comFalha: number;
  };
  /** Produtos sem NCM de 8 dígitos (caem no NCM padrão ou bloqueiam). */
  produtosSemNcm: number;
  automatica: boolean;
}

const STATUS_FILA = ["processando", "rejeitada", "erro", "pendente"];

/** Início do dia AAAA-MM-DD em Brasília, como instante real (T5). */
function diaBrasilia(iso: string | undefined, fim = false): Date | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00-03:00`);
  if (Number.isNaN(d.getTime())) return null;
  return fim ? new Date(d.getTime() + 864e5) : d;
}

/** Filtro de vendas da central — exportado para teste. */
export function whereDaCentral(
  org: string,
  f: NfceFiltros = {},
): Prisma.SaleWhereInput {
  const and: Prisma.SaleWhereInput[] = [{ organizationId: org }];
  const de = diaBrasilia(f.de);
  const ate = diaBrasilia(f.ate, true);
  if (de || ate)
    and.push({ createdAt: { ...(de ? { gte: de } : {}), ...(ate ? { lt: ate } : {}) } });
  if (f.venda) and.push({ id: f.venda });
  const q = (f.q ?? "").trim();
  if (q)
    and.push({
      OR: [
        { customer: { name: { contains: q, mode: "insensitive" } } },
        { id: { endsWith: q.toLowerCase() } },
      ],
    });
  if (f.modelo === "65" || f.modelo === "55")
    and.push({
      OR: [
        { fiscalDoc: { modelo: f.modelo } },
        { fiscalDoc: { is: null }, fiscalEmission: { modelo: f.modelo } },
      ],
    });
  switch (f.status) {
    case "autorizada":
    case "cancelada":
      and.push({ fiscalDoc: { status: f.status } });
      break;
    case "sem_nota":
      and.push({ fiscalDoc: { is: null }, fiscalEmission: { is: null } });
      break;
    default:
      if (f.status && STATUS_FILA.includes(f.status))
        and.push({
          fiscalEmission: { status: f.status },
          OR: [
            { fiscalDoc: { is: null } },
            { fiscalDoc: { status: "cancelada" } },
          ],
        });
  }
  return { AND: and };
}

/** Status mostrado na central para uma venda (função pura). */
export function statusDaCentral(
  doc: { status: string } | null | undefined,
  emissao: { status: string } | null | undefined,
): NfceRowStatus {
  if (doc?.status === "autorizada") return "autorizada";
  const fila = emissao?.status;
  if (fila && STATUS_FILA.includes(fila)) return fila as NfceRowStatus;
  if (doc?.status === "cancelada") return "cancelada";
  return emissao ? "pendente" : "sem_nota";
}

export async function getNfceOverview(
  org: string,
  rawPage = 1,
  filtros: NfceFiltros = {},
): Promise<NfceOverview> {
  // Mês e dia de Brasília como instantes reais (T5): dataEmissao é carimbo
  // de instante, e o servidor de produção roda em UTC.
  const startMonth = inicioDoMesReal();
  const startDay = inicioDoDiaReal();
  const where = whereDaCentral(org, filtros);

  // UMA onda: configuração, KPIs e a página pedida da lista (D62).
  const listar = (p: number) =>
    prisma.sale.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (p - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { fiscalDoc: true, fiscalEmission: true, customer: true },
    });
  const pedida = clampPage(rawPage, Number.MAX_SAFE_INTEGER);

  const [
    config,
    salesTotal,
    mes,
    emitidasHoje,
    pendentes,
    comFalha,
    produtosSemNcm,
    salesPedida,
  ] = await Promise.all([
    ensureFiscalConfig(org),
    prisma.sale.count({ where }),
    prisma.fiscalDocument.aggregate({
      where: {
        organizationId: org,
        status: "autorizada",
        dataEmissao: { gte: startMonth },
      },
      _count: true,
      _sum: { valorTotal: true },
    }),
    prisma.fiscalDocument.count({
      where: {
        organizationId: org,
        status: "autorizada",
        dataEmissao: { gte: startDay },
      },
    }),
    prisma.sale.count({
      where: {
        organizationId: org,
        OR: [
          { fiscalDoc: { is: null } },
          { fiscalDoc: { status: "cancelada" } },
        ],
      },
    }),
    prisma.fiscalEmission.count({
      where: { organizationId: org, status: { in: ["rejeitada", "erro"] } },
    }),
    // NCM de 8 dígitos é o que a SEFAZ valida; contado no banco por regex.
    prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*)::bigint AS n FROM ${T("Product")}
      WHERE "organizationId" = ${org} AND "deletedAt" IS NULL
        AND regexp_replace("ncm", '[^0-9]', '', 'g') !~ '^[0-9]{8}$'`.then((r) =>
      Number(r[0]?.n ?? 0),
    ),
    listar(pedida),
  ]);

  const page = clampPage(rawPage, salesTotal);
  const sales = page === pedida ? salesPedida : await listar(page);

  const rows: NfceRow[] = sales.map((s) => {
    const d = s.fiscalDoc;
    const e = s.fiscalEmission;
    const status = statusDaCentral(d, e);
    const autorizada = status === "autorizada" && d;
    return {
      saleId: s.id,
      docId: d?.id ?? null,
      numero: d?.numero ?? null,
      status,
      modelo: (d?.modelo ?? e?.modelo) === "55" ? "55" : "65",
      chave: d?.chave ?? null,
      total: money(s.total),
      cliente: s.customer?.name ?? (s.consumerDoc ? `Doc. ${s.consumerDoc}` : "Consumidor não identificado"),
      quando: s.createdAt.toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
      simulado: Boolean(d) && !d!.provider,
      podeCancelar:
        Boolean(autorizada) &&
        withinCancelWindow(d!.modelo, d!.dataAutorizacao ?? d!.dataEmissao),
      prazoCancelamento: autorizada
        ? cancelWindowLabel(d!.modelo, d!.dataAutorizacao ?? d!.dataEmissao)
        : "",
      ultimoErro: e?.ultimoErro ?? "",
      tentativas: e?.tentativas ?? 0,
      origem: e?.origem ?? "",
    };
  });

  return {
    config: toConfigView(config),
    rows,
    pageMeta: pageMeta(page, salesTotal),
    kpis: {
      autorizadasMes: mes._count,
      valorMes: money(mes._sum.valorTotal),
      emitidasHoje,
      pendentes,
      comFalha,
    },
    produtosSemNcm,
    automatica: config.nfceAutomatica,
  };
}

export { PAY_LABEL };

/**
 * Recorte do estabelecimento para a regra de prontidão. Existe para a regra
 * continuar PURA: ela recebe dado, não consulta banco.
 */
export async function getEstablishmentSnapshot(
  org: string,
): Promise<EstablishmentSnapshot> {
  return toSnapshot(await ensureFiscalConfig(org));
}

/**
 * Recorte do estabelecimento para a regra de prontidão, a partir de uma config
 * JÁ CARREGADA. Separado de `getEstablishmentSnapshot` porque `emitNfce` já tem
 * a config em mãos — reler o banco ali só para montar o mesmo objeto seria uma
 * consulta a mais em cada venda.
 */
function toSnapshot(c: FiscalCfg): EstablishmentSnapshot {
  return {
    cnpj: c.cnpj,
    razaoSocial: c.razaoSocial,
    ie: c.ie,
    inscricaoMunicipal: c.inscricaoMunicipal,
    cMun: c.cMun,
    municipio: c.municipio,
    uf: c.uf,
    cep: c.cep,
    logradouro: c.logradouro,
    numeroEnd: c.numeroEnd,
    bairro: c.bairro,
    crt: c.crt,
    cscId: c.cscId,
    csc: c.csc,
    defaultNcm: c.defaultNcm,
    provider: c.provider,
    ambiente: c.ambiente,
    certValidoAte: c.certValidoAte,
    certHabilitado: Boolean(c.focusTokenProducao || c.focusTokenHomologacao),
    respNome: c.respNome,
    respCpf: c.respCpf,
  };
}

/**
 * O que impede a emissão de NFC-e AGORA — a mesma regra que `emitNfce` aplica
 * (provedor resolvível + gate de prontidão). Lista vazia = apta.
 */
export async function pendenciasParaEmitir(org: string): Promise<string[]> {
  return (await situacaoFiscal(org)).pendencias;
}

/** Uma leitura da config: pendências + se a emissão automática está ligada. */
export async function situacaoFiscal(
  org: string,
): Promise<{ pendencias: string[]; automatica: boolean }> {
  const cfg = await ensureFiscalConfig(org);
  const r = resolveFiscalProvider(cfg);
  const pendencias =
    r.kind === "error"
      ? [r.error]
      : blockingForEmission(toSnapshot(cfg), "nfce", {
          simulated: r.kind === "simulate",
        }).map((f) => f.label);
  return { pendencias, automatica: cfg.nfceAutomatica };
}

/** Prontidão fiscal calculada a partir do cadastro atual. */
export async function getFiscalReadiness(org: string) {
  const snap = await getEstablishmentSnapshot(org);
  // Sem contrato ativo com o provedor, o envio do certificado não está
  // liberado — e a pendência passa a ser descrita como nossa.
  const docs = evaluateReadiness(snap, {
    certificateUploadAvailable: Boolean(process.env.FOCUS_NFE_PARTNER_TOKEN),
  });
  return { docs, status: overallStatus(docs) };
}
