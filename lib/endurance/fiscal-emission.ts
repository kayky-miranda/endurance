import "server-only";
import { prisma, prismaAdmin, type Tx } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { logger } from "@/lib/logger";
import { emitNfce } from "./fiscal-service";
import { emitNfe } from "./nfe-service";
import {
  classificarFalha,
  docDaNota,
  escolherModelo,
  isEmissionStatus,
  LOCK_TTL_MS,
  mensagemParaOperador,
  podeProcessar,
  proximaTentativaEm,
  refDoProvedor,
  statusAposFalha,
  type EmissionStatus,
  type ModeloFiscal,
} from "./fiscal-emission-rules";

// ---------------------------------------------------------------------------
// Emissão fiscal no ATO DA VENDA (D63).
//
// O PDV grava a venda (estoque, recebíveis, caixa — uma transação só) e, com
// a emissão automática ligada, deixa na MESMA transação uma linha pendente em
// FiscalEmission. A transmissão acontece DEPOIS, fora da transação da venda:
//
//   - a venda nunca espera a SEFAZ nem é desfeita por ela — falha fiscal não
//     duplica venda, pagamento ou movimentação de estoque;
//   - a linha pendente é durável: se o navegador fechar antes de transmitir,
//     a retomada (tela do PDV, central fiscal, cron) encontra e envia.
//
// Duplicidade: só transmite quem "pega" a linha num UPDATE condicional
// (status permitido OU trava vencida). Dois cliques, duas abas ou o cron
// concorrendo com o caixa — um só transmite; os outros leem o estado. E o
// provedor recebe sempre a mesma referência por tentativa, então até uma
// resposta perdida no meio do caminho é recuperada sem segunda nota.
// ---------------------------------------------------------------------------

export interface EmissionView {
  saleId: string;
  status: EmissionStatus;
  modelo: ModeloFiscal;
  origem: string;
  tentativas: number;
  mensagem: string;
  ultimoErro: string;
  proximaTentativa: string | null;
  docId: string | null;
  numero: number | null;
  chave: string | null;
  /** URL de consulta pública (QR Code) — o que se compartilha com o cliente. */
  consultaUrl: string | null;
  simulado: boolean;
  /** Recado da cota de documentos do plano, quando a emissão acabou de sair. */
  avisoCota?: string;
}

export interface FiscalEventInput {
  org: string;
  saleId: string;
  tipo: string;
  detalhe?: string;
  modelo?: string;
  actorName?: string;
}

/** Grava um evento no histórico fiscal. Nunca derruba quem chamou. */
export async function registrarEventoFiscal(
  e: FiscalEventInput,
  db: Pick<Tx, "fiscalEvent"> = prisma,
): Promise<void> {
  try {
    await db.fiscalEvent.create({
      data: {
        organizationId: e.org,
        saleId: e.saleId,
        tipo: e.tipo,
        detalhe: (e.detalhe ?? "").slice(0, 500),
        modelo: e.modelo ?? "65",
        actorName: (e.actorName ?? "").slice(0, 120),
      },
    });
  } catch (err) {
    logger.error("Falha ao registrar evento fiscal", {
      org: e.org,
      saleId: e.saleId,
      tipo: e.tipo,
      err: String(err),
    });
  }
}

/**
 * Dentro da transação da venda: deixa a emissão pedida. Não transmite nada.
 * Se a transação da venda for desfeita, a linha some junto — nunca existe
 * pedido de nota para venda que não existe.
 */
export async function solicitarEmissaoNaVenda(
  tx: Tx,
  input: { org: string; saleId: string; modelo: ModeloFiscal; actorName: string },
): Promise<void> {
  await tx.fiscalEmission.create({
    data: {
      organizationId: input.org,
      saleId: input.saleId,
      modelo: input.modelo,
      status: "pendente",
      origem: "auto",
    },
  });
  await registrarEventoFiscal(
    {
      org: input.org,
      saleId: input.saleId,
      tipo: "solicitada",
      detalhe: "Emissão automática pedida ao finalizar a venda no PDV.",
      modelo: input.modelo,
      actorName: input.actorName,
    },
    tx,
  );
}

/** A empresa emite automaticamente? (lido antes da transação da venda) */
export async function emissaoAutomaticaLigada(org: string): Promise<boolean> {
  const cfg = await prisma.fiscalConfig.findUnique({
    where: { organizationId: org },
    select: { nfceAutomatica: true },
  });
  return Boolean(cfg?.nfceAutomatica);
}

type EmissionRow = NonNullable<
  Awaited<ReturnType<typeof prisma.fiscalEmission.findUnique>>
>;

async function montarView(
  org: string,
  saleId: string,
  row?: EmissionRow | null,
): Promise<EmissionView | null> {
  const [em, doc] = await Promise.all([
    row !== undefined
      ? Promise.resolve(row)
      : prisma.fiscalEmission.findUnique({ where: { saleId } }),
    prisma.fiscalDocument.findUnique({
      where: { saleId },
      select: {
        id: true,
        organizationId: true,
        numero: true,
        chave: true,
        status: true,
        modelo: true,
        qrCode: true,
        provider: true,
      },
    }),
  ]);
  if (em && em.organizationId !== org) return null;
  const docOk = doc && doc.organizationId === org ? doc : null;
  if (!em && !docOk) return null;

  // O documento fiscal é a verdade final: autorizada/cancelada vêm dele.
  let status: EmissionStatus = em && isEmissionStatus(em.status)
    ? em.status
    : "pendente";
  if (docOk?.status === "autorizada") status = "autorizada";
  else if (docOk?.status === "cancelada" && status === "autorizada")
    status = "cancelada";

  const modelo = ((docOk?.modelo ?? em?.modelo) === "55" ? "55" : "65") as ModeloFiscal;
  const ativo = docOk && status === "autorizada" ? docOk : null;
  return {
    saleId,
    status,
    modelo,
    origem: em?.origem ?? "manual",
    tentativas: em?.tentativas ?? 0,
    ultimoErro: em?.ultimoErro ?? "",
    mensagem: mensagemParaOperador(
      status,
      modelo,
      ativo?.numero,
      em?.ultimoErro,
    ),
    proximaTentativa: em?.proximaTentativa?.toISOString() ?? null,
    docId: docOk?.id ?? null,
    numero: docOk?.numero ?? null,
    chave: docOk?.chave ?? null,
    consultaUrl: ativo?.qrCode || null,
    simulado: Boolean(docOk) && !docOk!.provider,
  };
}

/** Estado atual da emissão de uma venda (para o PDV acompanhar). */
export async function getEmissionView(
  org: string,
  saleId: string,
): Promise<EmissionView | null> {
  return montarView(org, saleId);
}

export interface ProcessOptions {
  origem: "auto" | "manual";
  actorName?: string;
  fetchImpl?: typeof fetch;
  agora?: Date;
}

/**
 * Transmite (ou retoma) a emissão de uma venda. Idempotente: chamar duas vezes
 * não emite duas notas. Devolve o estado final visto por quem chamou.
 */
export async function processarEmissao(
  org: string,
  saleId: string,
  opts: ProcessOptions,
): Promise<{ ok: true; view: EmissionView } | { ok: false; error: string }> {
  const agora = opts.agora ?? new Date();
  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    select: {
      id: true,
      organizationId: true,
      consumerDoc: true,
      canceledAt: true,
      customer: { select: { document: true } },
      fiscalDoc: { select: { id: true, status: true, modelo: true } },
      _count: { select: { items: { where: { productId: null } } } },
    },
  });
  if (!sale || sale.organizationId !== org)
    return { ok: false, error: "Venda não encontrada." };
  // Linha sem produto = serviço (pedido de venda, D71): não cabe em NFC-e/NF-e.
  if (sale._count.items > 0)
    return { ok: false, error: "Esta venda tem serviço. Serviço usa NFS-e, que o sistema ainda não emite." };
  // Venda cancelada (D64): nada a transmitir; a fila, se existir, fecha.
  if (sale.canceledAt) {
    await prisma.fiscalEmission.updateMany({
      where: { saleId, organizationId: org, status: { not: "autorizada" } },
      data: { status: "cancelada", lockedAt: null, proximaTentativa: null },
    });
    return { ok: false, error: "Venda cancelada — não há nota a emitir." };
  }

  const escolha = escolherModelo(
    docDaNota(sale.consumerDoc, sale.customer?.document),
  );
  const modeloInicial: ModeloFiscal = escolha.ok
    ? escolha.modelo
    : sale.fiscalDoc?.modelo === "55"
      ? "55"
      : "65";

  // Garante a linha da fila. Venda antiga (anterior à fila) ou emissão manual
  // sem pedido automático: nasce aqui. Uma venda já com nota cancelada nasce
  // "cancelada", para a próxima tentativa usar referência nova no provedor.
  const statusInicial: EmissionStatus =
    sale.fiscalDoc?.status === "autorizada"
      ? "autorizada"
      : sale.fiscalDoc?.status === "cancelada"
        ? "cancelada"
        : "pendente";
  try {
    await prisma.fiscalEmission.upsert({
      where: { saleId },
      create: {
        organizationId: org,
        saleId,
        modelo: modeloInicial,
        status: statusInicial,
        origem: opts.origem,
        docId: sale.fiscalDoc?.id ?? null,
      },
      update: {},
    });
  } catch (e) {
    // Dois cliques simultâneos na mesma venda sem linha: os dois tentam criar
    // e um perde na unicidade de saleId. A linha existe — é o que importa.
    if ((e as { code?: string }).code !== "P2002") throw e;
  }

  // Nota ativa: nada a transmitir. Sincroniza a fila e devolve.
  if (sale.fiscalDoc?.status === "autorizada") {
    await prisma.fiscalEmission.updateMany({
      where: { saleId, organizationId: org, status: { not: "autorizada" } },
      data: {
        status: "autorizada",
        docId: sale.fiscalDoc.id,
        lockedAt: null,
        proximaTentativa: null,
        ultimoErro: "",
      },
    });
    return { ok: true, view: (await montarView(org, saleId))! };
  }

  // ---- Pegar a linha (trava) ----------------------------------------------
  const atual = await prisma.fiscalEmission.findUnique({ where: { saleId } });
  if (!atual || atual.organizationId !== org)
    return { ok: false, error: "Venda não encontrada." };

  const travaVencidaAntes = new Date(agora.getTime() - LOCK_TTL_MS);
  const permitidos = (
    ["pendente", "erro", "rejeitada", "cancelada"] as const
  ).filter((s) => podeProcessar(s, opts.origem));
  // Reemissão depois de cancelamento: referência nova no provedor.
  const reemissao = atual.status === "cancelada";
  const pegou = await prisma.fiscalEmission.updateMany({
    where: {
      saleId,
      organizationId: org,
      updatedAt: atual.updatedAt,
      OR: [
        { status: { in: [...permitidos] } },
        { status: "processando", lockedAt: { lt: travaVencidaAntes } },
      ],
    },
    data: {
      status: "processando",
      lockedAt: agora,
      tentativas: { increment: 1 },
      modelo: modeloInicial,
      ...(opts.origem === "manual" ? { origem: "manual" } : {}),
      ...(reemissao ? { sequencia: { increment: 1 } } : {}),
    },
  });
  if (pegou.count === 0) {
    // Outro processo está transmitindo, ou o estado não permite (ex.: o
    // automático não reenvia rejeição). Devolve o que existe.
    return { ok: true, view: (await montarView(org, saleId))! };
  }
  const linha = (await prisma.fiscalEmission.findUnique({ where: { saleId } }))!;

  await registrarEventoFiscal({
    org,
    saleId,
    tipo: linha.tentativas > 1 ? "reenvio" : "transmitida",
    detalhe: `Tentativa ${linha.tentativas}${reemissao ? " · nova emissão após cancelamento" : ""} (${opts.origem === "auto" ? "automática" : "manual"}).`,
    modelo: linha.modelo,
    actorName: opts.actorName,
  });

  // ---- Transmitir -----------------------------------------------------------
  let resultado: {
    ok: boolean;
    error?: string;
    retry?: boolean;
    numero?: number;
    docId?: string;
    avisoCota?: string;
  };
  if (!escolha.ok) {
    resultado = { ok: false, error: escolha.error };
  } else {
    try {
      resultado =
        escolha.modelo === "55"
          ? await emitNfe(org, saleId)
          : await emitNfce(org, saleId, {
              ref: refDoProvedor(saleId, linha.sequencia),
              fetchImpl: opts.fetchImpl,
            });
    } catch (e) {
      // Exceção inesperada (rede caiu no meio, banco oscilou): transitória.
      logger.error("Emissão fiscal lançou exceção", {
        org,
        saleId,
        err: String(e),
      });
      resultado = {
        ok: false,
        retry: true,
        error: "Falha inesperada na comunicação fiscal.",
      };
    }
  }

  // ---- Registrar o desfecho ---------------------------------------------------
  if (resultado.ok) {
    await prisma.fiscalEmission.update({
      where: { saleId },
      data: {
        status: "autorizada",
        docId: resultado.docId ?? null,
        lockedAt: null,
        proximaTentativa: null,
        ultimoErro: "",
      },
    });
    await registrarEventoFiscal({
      org,
      saleId,
      tipo: "autorizada",
      detalhe: `${linha.modelo === "55" ? "NF-e" : "NFC-e"} nº ${resultado.numero ?? "?"} autorizada.`,
      modelo: linha.modelo,
      actorName: opts.actorName,
    });
  } else {
    const natureza = classificarFalha(resultado);
    const status = statusAposFalha(natureza);
    await prisma.fiscalEmission.update({
      where: { saleId },
      data: {
        status,
        lockedAt: null,
        ultimoErro: (resultado.error ?? "").slice(0, 500),
        proximaTentativa: proximaTentativaEm(natureza, linha.tentativas, agora),
      },
    });
    await registrarEventoFiscal({
      org,
      saleId,
      tipo: status === "rejeitada" ? "rejeitada" : "erro",
      detalhe: resultado.error ?? "",
      modelo: linha.modelo,
      actorName: opts.actorName,
    });
  }

  const view = (await montarView(org, saleId))!;
  if (resultado.ok && resultado.avisoCota) view.avisoCota = resultado.avisoCota;
  return { ok: true, view };
}

/** Depois de cancelar a nota: a fila passa a "cancelada" (permite reemitir). */
export async function registrarCancelamentoNaFila(
  org: string,
  docId: string,
  motivo: string,
  actorName: string,
): Promise<void> {
  const doc = await prisma.fiscalDocument.findUnique({
    where: { id: docId },
    select: { organizationId: true, saleId: true, modelo: true },
  });
  if (!doc || doc.organizationId !== org) return;
  await prisma.fiscalEmission.updateMany({
    where: { saleId: doc.saleId, organizationId: org },
    data: { status: "cancelada", lockedAt: null, proximaTentativa: null },
  });
  await registrarEventoFiscal({
    org,
    saleId: doc.saleId,
    tipo: "cancelada",
    detalhe: motivo,
    modelo: doc.modelo,
    actorName,
  });
}

/** Histórico fiscal de uma venda, mais recente primeiro. */
export async function getFiscalHistory(org: string, saleId: string) {
  const rows = await prisma.fiscalEvent.findMany({
    where: { organizationId: org, saleId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return rows.map((r) => ({
    tipo: r.tipo,
    detalhe: r.detalhe,
    modelo: r.modelo,
    actor: r.actorName,
    em: r.createdAt.toISOString(),
  }));
}

/** O que está vencido para reenvio automático. */
function filtroVencidas(agora: Date, org?: string) {
  const travaVencida = new Date(agora.getTime() - LOCK_TTL_MS);
  // Pedido com menos de 1 minuto é do caixa que acabou de vender: ele mesmo
  // transmite. Não disputar com ele.
  const recente = new Date(agora.getTime() - 60_000);
  return {
    ...(org ? { organizationId: org } : {}),
    OR: [
      {
        status: "pendente",
        createdAt: { lt: recente },
      },
      {
        status: "erro",
        proximaTentativa: { lte: agora },
      },
      { status: "processando", lockedAt: { lt: travaVencida } },
    ],
  };
}

/**
 * Retomada de UMA empresa — chamada ao abrir o PDV ou a central fiscal (em
 * `after()`, sem atrasar a página). Barata: um SELECT indexado quando não há
 * nada pendente.
 */
export async function retomarPendentesDaEmpresa(
  org: string,
  limite = 5,
): Promise<number> {
  const agora = new Date();
  const vencidas = await prisma.fiscalEmission.findMany({
    where: filtroVencidas(agora, org),
    select: { saleId: true },
    orderBy: { createdAt: "asc" },
    take: limite,
  });
  for (const v of vencidas)
    await processarEmissao(org, v.saleId, {
      origem: "auto",
      actorName: "Reenvio automático",
    });
  return vencidas.length;
}

/**
 * Retomada GLOBAL (cron). Descobre as empresas com o cliente sem escopo e faz
 * o trabalho de cada uma dentro do escopo dela (padrão dos crons, AGENTS §4).
 */
export async function retomarPendentesGlobal(limite = 50): Promise<{
  empresas: number;
  processadas: number;
}> {
  const agora = new Date();
  const vencidas = await prismaAdmin.fiscalEmission.findMany({
    where: filtroVencidas(agora),
    select: { organizationId: true, saleId: true },
    orderBy: { createdAt: "asc" },
    take: limite,
  });
  const porEmpresa = new Map<string, string[]>();
  for (const v of vencidas)
    porEmpresa.set(v.organizationId, [
      ...(porEmpresa.get(v.organizationId) ?? []),
      v.saleId,
    ]);

  let processadas = 0;
  for (const [org, vendas] of porEmpresa) {
    await comEscopo(org, async () => {
      for (const saleId of vendas) {
        try {
          await processarEmissao(org, saleId, {
            origem: "auto",
            actorName: "Reenvio automático",
          });
          processadas++;
        } catch (e) {
          logger.error("Reenvio fiscal falhou", { org, saleId, err: String(e) });
        }
      }
    });
  }
  return { empresas: porEmpresa.size, processadas };
}

/**
 * O que impede a emissão hoje (lista vazia = apta). Usado para ligar a opção
 * automática: ligar com o cadastro incompleto encheria a fila de rejeições.
 */
export { pendenciasParaEmitir, situacaoFiscal } from "./fiscal-service";
