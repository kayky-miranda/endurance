/**
 * Leitura do catálogo comercial — banco primeiro, TypeScript como fallback.
 *
 * O catálogo em `billing.ts` continua sendo a verdade enquanto uma assinatura
 * não aponta para uma `PlanVersion`. Isso não é indecisão: é o único jeito de
 * introduzir preço configurável sem reprecificar quem já é cliente. Um contrato
 * com `planVersionId` nulo é um contrato anterior a esta mudança, e ele tem de
 * continuar valendo exatamente pelo que foi assinado.
 *
 * Quem chama não precisa saber de onde veio: `condicoesDaAssinatura` devolve
 * `CondicoesComerciais` nos dois casos, e o motor de preço cobra igual.
 */

import { prisma } from "@/lib/db";
import type { CondicoesComerciais, EstrategiaPreco } from "./billing-engine";
import { reaisParaCents } from "./billing-engine";
import {
  PLAN_CATALOG,
  planLabel,
  type PlanDef,
  type PlanFeature,
} from "./billing";

/** Franquias e capacidades do ciclo, independentes da origem. */
export interface Entitlements {
  /** 0 = ilimitado. */
  seats: number;
  /** Centavos por usuário adicional. Nulo = não vende avulso. */
  extraSeatCents: number | null;
  /** -1 = sem teto. */
  aiCredits: number;
  /** -1 = sem teto. */
  fiscalDocs: number;
  /** Centavos por documento fiscal excedente. */
  fiscalOverageCents: number;
  /** Capacidades que ESTE nível acrescenta. */
  adds: PlanFeature[];
}

export interface TermosComerciais {
  planId: string;
  /**
   * Nome de exibição. Vem do banco quando os termos vêm de uma versão — o
   * `planLabel` do catálogo TypeScript cai no id para os planos novos (Flex,
   * Growth, Scale não existem lá), e "Assinatura flex" numa fatura é desleixo
   * visível pelo cliente.
   */
  planName: string;
  /** Nulo quando veio do catálogo TypeScript. */
  planVersionId: string | null;
  /** Nulo quando veio do catálogo TypeScript. */
  versao: number | null;
  origem: "banco" | "catalogo";
  condicoes: CondicoesComerciais;
  entitlements: Entitlements;
}

function estrategiaValida(v: string): EstrategiaPreco {
  return v === "HYBRID" || v === "USAGE_BASED" ? v : "FIXED";
}

/**
 * Termos de uma versão específica. É o caminho dos contratos novos.
 *
 * Não filtra por vigência de propósito: uma versão expirada continua válida
 * para quem a contratou. Vigência governa quem PODE contratar (ver
 * `versaoVigente`), não quem já contratou.
 */
export async function termosDaVersao(
  planVersionId: string,
): Promise<TermosComerciais | null> {
  const v = await prisma.planVersion.findUnique({
    where: { id: planVersionId },
    include: { plan: { select: { name: true } } },
  });
  if (!v) return null;

  return {
    planId: v.planId,
    planName: v.plan?.name ?? planLabel(v.planId),
    planVersionId: v.id,
    versao: v.version,
    origem: "banco",
    condicoes: {
      estrategia: estrategiaValida(v.estrategia),
      mensalidadeCents: v.mensalidadeCents,
      percentualBps: v.percentualBps,
      tetoCents: v.tetoCents,
    },
    entitlements: {
      seats: v.seats,
      extraSeatCents: v.extraSeatCents,
      aiCredits: v.aiCredits,
      fiscalDocs: v.fiscalDocs,
      fiscalOverageCents: v.fiscalOverageCents,
      adds: v.adds as PlanFeature[],
    },
  };
}

/** Preço do excedente fiscal do catálogo TS, em centavos. */
export const FISCAL_OVERAGE_PADRAO_CENTS = 25;

/**
 * Termos derivados do catálogo TypeScript. Fallback para contrato antigo.
 *
 * Todo plano do catálogo é FIXED: o modelo híbrido nasce no banco. Por isso
 * `percentualBps` e `tetoCents` saem zerados aqui — e não porque foram
 * esquecidos.
 */
export function termosDoCatalogo(plan: string): TermosComerciais | null {
  // Busca EXATA, de propósito. `asPlanId` normaliza id desconhecido para
  // "starter", o que é defensivo para liberar acesso (dá o menor plano) e
  // perigoso para cobrar: "starter" custa R$ 0, então um nome corrompido ou
  // renomeado faturaria zero em silêncio. Aqui é via de cobrança — plano que
  // não existe tem de falhar e ser investigado.
  const p: PlanDef | undefined = PLAN_CATALOG.find((x) => x.id === plan);
  if (!p) return null;

  return {
    planId: p.id,
    planName: p.name,
    planVersionId: null,
    versao: null,
    origem: "catalogo",
    condicoes: {
      estrategia: "FIXED",
      mensalidadeCents: reaisParaCents(p.priceMonthly ?? 0),
      percentualBps: 0,
      tetoCents: 0,
    },
    entitlements: {
      seats: p.seats,
      extraSeatCents:
        p.extraSeatPrice == null ? null : reaisParaCents(p.extraSeatPrice),
      aiCredits: p.aiCredits,
      fiscalDocs: p.fiscalDocs,
      fiscalOverageCents: FISCAL_OVERAGE_PADRAO_CENTS,
      adds: p.adds,
    },
  };
}

/**
 * Termos que valem para uma assinatura, resolvendo a origem.
 *
 * Ordem: versão contratada → catálogo pelo nome do plano. Se a versão
 * contratada desapareceu do banco (não deveria: a FK é `SET NULL`, não
 * `CASCADE` de linha), cai no catálogo em vez de falhar — cobrar pelo plano
 * antigo é ruim, mas não cobrar é pior.
 */
export async function condicoesDaAssinatura(sub: {
  plan: string;
  planVersionId: string | null;
}): Promise<TermosComerciais | null> {
  if (sub.planVersionId) {
    const t = await termosDaVersao(sub.planVersionId);
    if (t) return t;
  }
  return termosDoCatalogo(sub.plan);
}

/**
 * Versão vigente de um plano — a que um contrato NOVO recebe.
 *
 * Vigente = já começou e não terminou. Havendo mais de uma (erro de cadastro),
 * vale a de maior `version`: a mais recente é a que o administrador quis.
 */
export async function versaoVigente(
  planId: string,
  em: Date = new Date(),
): Promise<TermosComerciais | null> {
  const v = await prisma.planVersion.findFirst({
    where: {
      planId,
      effectiveFrom: { lte: em },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: em } }],
    },
    orderBy: { version: "desc" },
  });
  return v ? termosDaVersao(v.id) : null;
}

/** Planos que o cliente pode contratar hoje, na ordem de exibição. */
export async function planosPublicados() {
  return prisma.plan.findMany({
    where: { status: "active" },
    orderBy: { rank: "asc" },
    include: {
      versions: {
        where: {
          effectiveFrom: { lte: new Date() },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }],
        },
        orderBy: { version: "desc" },
        take: 1,
      },
    },
  });
}

/**
 * Franquias e capacidades que valem para uma organização, resolvendo a origem.
 *
 * É o ponto único por onde todo teto de consumo deve passar. Antes disto, cada
 * módulo de cota lia o catálogo TypeScript pelo NOME do plano
 * (`planAiCredits(ctx.plan)`), o que tornava impossível vender um plano com
 * franquia diferente sem fazer deploy — e tornava a versão contratada
 * decorativa: a fatura usava a versão, a cota usava o catálogo, e as duas
 * podiam discordar.
 *
 * Devolve `null` quando não há assinatura; o chamador decide o que isso
 * significa no contexto dele (conta nova em teste, normalmente).
 */
export async function entitlementsDaOrganizacao(
  orgId: string,
): Promise<Entitlements | null> {
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: { plan: true, planVersionId: true },
  });
  if (!sub) return null;
  const t = await condicoesDaAssinatura(sub);
  return t?.entitlements ?? null;
}
