import "server-only";
import { prisma, prismaAdmin } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { logger } from "@/lib/logger";
import { ensureFiscalConfig } from "./fiscal-service";
import {
  createFocusDfe,
  type FocusDfe,
  type TipoManifestacao,
} from "./fiscal-providers/focus-dfe";
import { descartarDocumento, getPurchaseSettings, registrarDocumento } from "./purchase-docs";

// ---------------------------------------------------------------------------
// DISTRIBUIÇÃO DE DF-e (D65): notas e CT-e que fornecedores e transportadoras
// emitiram contra o CNPJ da empresa, capturados pelo Focus NFe — o mesmo
// provedor da emissão (sem segundo contrato).
//
// Regras deliberadas:
//  - Sincronização INCREMENTAL por `versao` (o Focus devolve X-Max-Version);
//    nada é baixado duas vezes.
//  - Intervalo mínimo: automática de hora em hora; manual a cada 10 min. A
//    SEFAZ pune consulta excessiva sem documento novo ("consumo indevido") e o
//    Focus limita 100 req/min por token.
//  - Capturar NÃO confirma nada: ciência automática é opcional (libera o XML
//    completo, não reconhece a operação); confirmação/desconhecimento só por
//    ação de quem tem permissão.
//  - Nada entra em estoque ou financeiro aqui — só no fim da conferência.
// ---------------------------------------------------------------------------

const UMA_HORA = 3600_000;
const DEZ_MIN = 600_000;
const MAX_PAGINAS = 10;

const BASE = {
  homologacao: "https://homologacao.focusnfe.com.br",
  producao: "https://api.focusnfe.com.br",
};

export type DfeDisponibilidade =
  | { ok: true; dfe: FocusDfe; cnpj: string; ambiente: "producao" | "homologacao" }
  | { ok: false; motivo: string };

/** O que a empresa precisa para capturar DF-e. Diz o motivo quando falta. */
export async function resolverDfe(
  org: string,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<DfeDisponibilidade> {
  if (process.env.FOCUS_DFE_ENABLED === "false")
    return { ok: false, motivo: "A captura de notas está desligada nesta instalação." };
  const cfg = await ensureFiscalConfig(org);
  if (cfg.provider !== "focusnfe")
    return {
      ok: false,
      motivo: "Configure o emissor real (Focus NFe) na aba Fiscal — a captura usa o mesmo provedor.",
    };
  const cnpj = (cfg.cnpj ?? "").replace(/\D/g, "");
  if (cnpj.length !== 14) return { ok: false, motivo: "Informe o CNPJ da empresa no estabelecimento." };
  if (cfg.certValidoAte && cfg.certValidoAte.getTime() < Date.now())
    return {
      ok: false,
      motivo: `O certificado digital A1 venceu em ${cfg.certValidoAte.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}. Envie o novo na aba Fiscal.`,
    };
  const producao = cfg.ambiente === "1";
  const token =
    ((producao ? cfg.focusTokenProducao : cfg.focusTokenHomologacao) || "").trim() ||
    (producao ? process.env.FOCUS_NFE_TOKEN_PRODUCAO : process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO) ||
    "";
  if (!token)
    return {
      ok: false,
      motivo: "Envie o certificado digital A1 da empresa na aba Fiscal para habilitar a captura de notas.",
    };
  return {
    ok: true,
    cnpj,
    ambiente: producao ? "producao" : "homologacao",
    dfe: createFocusDfe({
      token,
      baseUrl: producao ? BASE.producao : BASE.homologacao,
      fetchImpl: deps.fetchImpl,
    }),
  };
}

export interface SyncResult {
  ok: boolean;
  pulou?: string;
  error?: string;
  novos: number;
  atualizados: number;
  cancelados: number;
  ctes: number;
  ciencias: number;
}

/**
 * Consulta o provedor e registra o que é novo. `manual` respeita 10 min entre
 * consultas; a automática, 1 h.
 */
export async function sincronizarDfe(
  org: string,
  opts: { manual?: boolean; fetchImpl?: typeof fetch; agora?: Date } = {},
): Promise<SyncResult> {
  const agora = opts.agora ?? new Date();
  const vazio = { novos: 0, atualizados: 0, cancelados: 0, ctes: 0, ciencias: 0 };
  const estado = await prisma.dfeSync.upsert({
    where: { organizationId: org },
    create: { organizationId: org },
    update: {},
  });
  const espera = opts.manual ? DEZ_MIN : UMA_HORA;
  if (estado.ultimaConsulta && agora.getTime() - estado.ultimaConsulta.getTime() < espera) {
    const min = Math.ceil((espera - (agora.getTime() - estado.ultimaConsulta.getTime())) / 60_000);
    return { ok: true, pulou: `Consultado há pouco — próxima consulta em ${min} min.`, ...vazio };
  }
  if (!opts.manual && estado.proximaConsulta && agora < estado.proximaConsulta)
    return { ok: true, pulou: "Aguardando o intervalo após falha.", ...vazio };

  const disp = await resolverDfe(org, { fetchImpl: opts.fetchImpl });
  if (!disp.ok) {
    await prisma.dfeSync.update({
      where: { organizationId: org },
      data: { ultimoErro: disp.motivo, ultimaConsulta: agora },
    });
    return { ok: false, error: disp.motivo, ...vazio };
  }

  // Trava otimista: duas sincronizações ao mesmo tempo (cron + botão) — só
  // uma avança. Grava a hora da consulta ANTES de consultar.
  const pegou = await prisma.dfeSync.updateMany({
    where: { organizationId: org, updatedAt: estado.updatedAt },
    data: { ultimaConsulta: agora },
  });
  if (pegou.count === 0) return { ok: true, pulou: "Outra sincronização em andamento.", ...vazio };

  const cfg = await getPurchaseSettings(org);
  const r = { ...vazio };
  let versaoNfe = Number(estado.versaoNfe);
  let versaoCte = Number(estado.versaoCte);
  let erro = "";
  let transitorio = false;

  try {
    // ---- NF-e ----
    for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
      const lista = await disp.dfe.listarNfes(disp.cnpj, versaoNfe);
      if (!lista.ok) {
        erro = lista.mensagem;
        transitorio = lista.transitorio;
        break;
      }
      for (const n of lista.itens) {
        if (n.chave.length !== 44) continue;
        let xml: string | undefined;
        if (n.completa) {
          const x = await disp.dfe.baixarXml("nfe", n.chave);
          if (x.ok) xml = x.xml;
        }
        const reg = await registrarDocumento(org, {
          origem: "dfe",
          xml,
          resumo: {
            chave: n.chave,
            modelo: "55",
            emitCnpj: n.emitenteDoc,
            emitNome: n.emitenteNome,
            total: n.valorTotal,
            dhEmi: n.dataEmissao,
            situacao: n.situacao,
            manifestacao: n.manifestacao || undefined,
            canceladaEm: n.dataCancelamento,
            dfeVersao: n.versao,
          },
        });
        if (!reg.ok) continue;
        if (reg.novo) r.novos++;
        else if (reg.enriquecido) r.atualizados++;
        if (n.situacao === "cancelada") r.cancelados++;
        if (reg.cancelamentoAposEntrada)
          logger.error("Nota de entrada cancelada DEPOIS de dar entrada — revisar", {
            org,
            chave: n.chave,
          });
        // Ciência automática: só libera o XML; não reconhece a operação.
        if (cfg.cienciaAutomatica && !n.completa && !n.manifestacao && n.situacao === "autorizada") {
          const m = await disp.dfe.manifestar(n.chave, "ciencia");
          if (m.ok) {
            r.ciencias++;
            await prisma.importedInvoice.updateMany({
              where: { organizationId: org, chave: n.chave },
              data: { manifestacao: "ciencia", manifestadoEm: new Date() },
            });
          }
        }
      }
      versaoNfe = lista.maxVersao;
      if (lista.itens.length < 100) break;
    }

    // ---- XML que faltou ----
    // A versão avança mesmo quando o download falha, e a nota não volta na
    // lista: sem esta retentativa ela ficava só no resumo para sempre.
    if (!erro) {
      const faltando = await prisma.importedInvoice.findMany({
        where: { organizationId: org, origem: "dfe", modelo: "55", completa: false, situacao: "autorizada", etapa: "faturado" },
        orderBy: { updatedAt: "asc" },
        take: 20,
        select: { id: true, chave: true },
      });
      for (const f of faltando) {
        const x = await disp.dfe.baixarXml("nfe", f.chave);
        if (x.ok) {
          const reg = await registrarDocumento(org, { origem: "dfe", xml: x.xml });
          if (reg.ok && reg.enriquecido) r.atualizados++;
        } else {
          // Vai para o fim da fila (updatedAt), para não travar as outras.
          await prisma.importedInvoice.update({ where: { id: f.id }, data: { completa: false } });
          if (x.transitorio) break;
        }
      }
    }

    // ---- CT-e (frete) ----
    if (!erro)
      for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
        const lista = await disp.dfe.listarCtes(disp.cnpj, versaoCte);
        if (!lista.ok) {
          erro = lista.mensagem;
          transitorio = lista.transitorio;
          break;
        }
        for (const c of lista.itens) {
          if (c.chave.length !== 44) continue;
          const reg = await registrarDocumento(org, {
            origem: "dfe",
            resumo: {
              chave: c.chave,
              modelo: "57",
              emitCnpj: c.emitenteDoc,
              emitNome: c.emitenteNome,
              total: c.valorTotal,
              dhEmi: c.dataEmissao,
              situacao: c.situacao,
              dfeVersao: c.versao,
            },
          });
          if (reg.ok && reg.novo) r.ctes++;
        }
        versaoCte = lista.maxVersao;
        if (lista.itens.length < 100) break;
      }
  } catch (e) {
    erro = `Falha inesperada na captura: ${(e as Error).message}`;
    transitorio = true;
  }

  await prisma.dfeSync.update({
    where: { organizationId: org },
    data: {
      versaoNfe: BigInt(versaoNfe),
      versaoCte: BigInt(versaoCte),
      ultimoErro: erro.slice(0, 500),
      totalRecebidos: { increment: r.novos + r.ctes },
      proximaConsulta: erro
        ? new Date(agora.getTime() + (transitorio ? 15 * 60_000 : 6 * UMA_HORA))
        : new Date(agora.getTime() + UMA_HORA),
    },
  });
  if (erro) return { ok: false, error: erro, ...r };
  return { ok: true, ...r };
}

const TIPOS: TipoManifestacao[] = ["ciencia", "confirmacao", "desconhecimento", "nao_realizada"];

/**
 * Manifestação do destinatário — SEMPRE por ação de alguém com permissão.
 * Desconhecimento e "não realizada" descartam o documento (nada entra).
 */
export async function manifestarDocumento(
  org: string,
  invoiceId: string,
  tipo: TipoManifestacao,
  justificativa: string,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; error?: string }> {
  if (!TIPOS.includes(tipo)) return { ok: false, error: "Tipo de manifestação inválido." };
  const doc = await prisma.importedInvoice.findUnique({ where: { id: invoiceId } });
  if (!doc || doc.organizationId !== org) return { ok: false, error: "Documento não encontrado." };
  if (doc.modelo !== "55") return { ok: false, error: "Manifestação existe só para NF-e." };
  if (doc.etapa === "conferido" && (tipo === "desconhecimento" || tipo === "nao_realizada"))
    return {
      ok: false,
      error: "Esta nota já deu entrada no estoque/financeiro. Desfaça a entrada antes de recusar a operação.",
    };
  if (tipo === "nao_realizada" && justificativa.trim().length < 15)
    return { ok: false, error: "Descreva por que a operação não foi realizada (mínimo 15 caracteres)." };
  const disp = await resolverDfe(org, deps);
  if (!disp.ok) return { ok: false, error: disp.motivo };
  const m = await disp.dfe.manifestar(doc.chave, tipo, justificativa.trim());
  if (!m.ok) return { ok: false, error: m.mensagem };
  await prisma.importedInvoice.update({
    where: { id: doc.id },
    data: { manifestacao: tipo, manifestadoEm: new Date() },
  });
  if (tipo === "desconhecimento" || tipo === "nao_realizada") await descartarDocumento(org, doc.id);
  return { ok: true };
}

/** Situação da captura, para a tela. */
export async function situacaoDfe(org: string) {
  const [estado, disp] = await Promise.all([
    prisma.dfeSync.findUnique({ where: { organizationId: org } }),
    resolverDfe(org),
  ]);
  return {
    disponivel: disp.ok,
    motivo: disp.ok ? "" : disp.motivo,
    ambiente: disp.ok ? disp.ambiente : null,
    ultimaConsulta: estado?.ultimaConsulta?.toISOString() ?? null,
    ultimoErro: estado?.ultimoErro ?? "",
    totalRecebidos: estado?.totalRecebidos ?? 0,
  };
}

/** Cron: sincroniza as empresas com provedor real, cada uma no seu escopo. */
export async function sincronizarDfeGlobal(): Promise<{ empresas: number; novos: number; falhas: number }> {
  const alvos = await prismaAdmin.fiscalConfig.findMany({
    where: { provider: "focusnfe" },
    select: { organizationId: true },
  });
  let novos = 0;
  let falhas = 0;
  for (const a of alvos) {
    try {
      const r = await comEscopo(a.organizationId, () => sincronizarDfe(a.organizationId));
      novos += r.novos + r.ctes;
      if (!r.ok) falhas++;
    } catch (e) {
      falhas++;
      logger.error("Sincronização de DF-e falhou", { org: a.organizationId, err: String(e) });
    }
  }
  return { empresas: alvos.length, novos, falhas };
}
