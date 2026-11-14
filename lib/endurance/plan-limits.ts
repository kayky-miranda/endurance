import "server-only";
import { cache } from "react";
import { prisma } from "@/lib/db";
import {
  PLAN_CATALOG,
  isLegacyOrg,
  planAllows,
  planRequiredFor,
  type PlanFeature,
  type PlanId,
} from "@/lib/endurance/billing";
import { graceDaysLeft, inGracePeriod } from "./billing-grace";

/**
 * Enforcement em runtime dos limites de cada plano. A UI esconde o botão de
 * "convidar usuário" quando o limite é atingido — esta camada é o gate real.
 *
 * Resolve o plano da organização a partir da Subscription (se faltar, assume
 * "starter"). `seats=0` no catálogo significa ilimitado (Enterprise).
 */

export interface PlanContext {
  plan: PlanId;
  status: "incomplete" | "trialing" | "active" | "past_due" | "canceled";
  seats: number; // 0 = ilimitado
  trialEndsAt: Date | null;
  trialExpired: boolean;
  /** Contrato anterior à vigência das capacidades: mantém tudo liberado. */
  legacyFullAccess: boolean;
  /** Início da carência por falha de pagamento (nulo = sem carência). */
  pastDueSince: Date | null;
  /** Há cartão cadastrado no gateway. */
  temCartao: boolean;
  /** Data agendada da primeira cobrança, quando já houver cartão. */
  primeiraCobrancaEm: Date | null;
  /** Atrasado, mas ainda dentro da carência — opera normalmente. */
  inGrace: boolean;
  /** Dias inteiros restantes de carência (0 fora dela). */
  graceDaysLeft: number;
}

/**
 * Deduplicado por request com React cache(), como `getWorkspace`.
 *
 * Sem isso o mesmo par de consultas rodava 3+ vezes por render: o layout resolve
 * o plano para desenhar os cadeados do menu, `loadModule` repete na página e o
 * medidor de IA repete de novo dentro de `getAiBalance`.
 */
export const resolvePlanContext = cache(async function resolvePlanContext(
  orgId: string,
): Promise<PlanContext> {
  // As duas leituras são independentes: a organização diz se o contrato é
  // anterior à vigência das capacidades, a assinatura diz o plano atual.
  const [sub, org] = await Promise.all([
    prisma.subscription.findUnique({
      where: { organizationId: orgId },
      select: {
        plan: true,
        status: true,
        seats: true,
        trialEndsAt: true,
        paymentMethodAt: true,
        firstChargeAt: true,
        legacyFullAccess: true,
        pastDueSince: true,
      },
    }),
    prisma.organization.findUnique({
      where: { id: orgId },
      select: { createdAt: true },
    }),
  ]);
  const legacyByAge = isLegacyOrg(org?.createdAt);
  if (!sub) {
    return {
      plan: "starter",
      status: "trialing",
      seats: 2,
      trialEndsAt: null,
      trialExpired: false,
      legacyFullAccess: legacyByAge,
      pastDueSince: null,
      inGrace: false,
      graceDaysLeft: 0,
      temCartao: false,
      primeiraCobrancaEm: null,
    };
  }
  const trialExpired =
    sub.status === "trialing" &&
    !!sub.trialEndsAt &&
    sub.trialEndsAt.getTime() < Date.now();
  return {
    plan: sub.plan as PlanId,
    status: sub.status as PlanContext["status"],
    seats: sub.seats,
    trialEndsAt: sub.trialEndsAt,
    trialExpired,
    legacyFullAccess: sub.legacyFullAccess || legacyByAge,
    pastDueSince: sub.pastDueSince,
    inGrace: inGracePeriod(sub.pastDueSince),
    graceDaysLeft: graceDaysLeft(sub.pastDueSince),
    temCartao: Boolean(sub.paymentMethodAt),
    primeiraCobrancaEm: sub.firstChargeAt,
  };
});

export interface SeatVerdict {
  ok: boolean;
  used: number;
  limit: number; // 0 = ilimitado
  error?: string;
}

/**
 * Verifica se há vaga (seat) disponível pra mais um usuário. Conta apenas
 * usuários ativos (excluindo `status='blocked'` e `'deleted'`).
 */
export async function checkSeatAvailability(
  orgId: string,
): Promise<SeatVerdict> {
  const ctx = await resolvePlanContext(orgId);
  if (ctx.seats === 0) return { ok: true, used: 0, limit: 0 };

  const used = await prisma.user.count({
    where: {
      organizationId: orgId,
      status: { notIn: ["blocked", "deleted"] },
    },
  });

  if (used >= ctx.seats) {
    const planDef = PLAN_CATALOG.find((p) => p.id === ctx.plan);
    return {
      ok: false,
      used,
      limit: ctx.seats,
      error: `Limite do plano ${planDef?.name ?? ctx.plan} atingido (${used}/${ctx.seats} usuários). Faça upgrade ou remova um usuário.`,
    };
  }
  return { ok: true, used, limit: ctx.seats };
}

/**
 * Bloqueia mutações sensíveis se a assinatura está em past_due ou canceled.
 * Leitura e operações de manutenção continuam liberadas.
 *
 * CARÊNCIA: `past_due` vindo de uma assinatura que estava ativa (cartão
 * recusado) não bloqueia nos primeiros dias — ver `billing-grace.ts`. Teste
 * expirado NÃO tem carência: ali ela já foram os 14 dias.
 */
export interface SubscriptionVerdict {
  ok: boolean;
  status: PlanContext["status"];
  error?: string;
}
export async function assertSubscriptionActive(
  orgId: string,
): Promise<SubscriptionVerdict> {
  const ctx = await resolvePlanContext(orgId);
  if (ctx.status === "incomplete")
    return {
      ok: false,
      status: ctx.status,
      error: "Cadastre um cartão para iniciar seus 7 dias gratuitos.",
    };
  if (ctx.status === "canceled")
    return {
      ok: false,
      status: ctx.status,
      error: "Assinatura cancelada. Reative o plano para continuar.",
    };
  if (ctx.status === "past_due" && !ctx.inGrace)
    return {
      ok: false,
      status: ctx.status,
      error: "Pagamento pendente. Regularize para liberar esta ação.",
    };
  if (ctx.trialExpired)
    return {
      ok: false,
      status: ctx.status,
      error: "Período de teste encerrado. Escolha um plano para continuar.",
    };
  return { ok: true, status: ctx.status };
}

// ---------------------------------------------------------------------------
// Capacidades do plano
// ---------------------------------------------------------------------------

export interface FeatureVerdict {
  ok: boolean;
  /** Menor plano que resolve — o que a tela de bloqueio deve oferecer. */
  requiredPlan: PlanId | null;
  error?: string;
}

/**
 * A organização pode usar a capacidade?
 *
 * Espelha `canAccessModule` (RBAC) de propósito: são duas perguntas diferentes
 * sobre o mesmo clique — "o seu PERFIL permite?" e "o seu PLANO inclui?" — e
 * manter o formato de resposta igual deixa as duas checagens intercambiáveis
 * nas telas.
 */
export async function checkPlanFeature(
  orgId: string,
  feature: PlanFeature,
): Promise<FeatureVerdict> {
  const ctx = await resolvePlanContext(orgId);
  if (planAllows(ctx.plan, feature, { legacyFullAccess: ctx.legacyFullAccess }))
    return { ok: true, requiredPlan: null };

  const required = planRequiredFor(feature);
  return {
    ok: false,
    requiredPlan: required,
    error: `Disponível no plano ${PLAN_CATALOG.find((p) => p.id === required)?.name ?? "superior"}.`,
  };
}

/**
 * Gate para server actions e rotas. Devolve o mesmo formato de
 * `requirePermission`, então o call-site trata os dois do mesmo jeito:
 *
 *   const gate = await requirePlanFeature(session.org, "api.access");
 *   if (!gate.ok) return gate;
 */
export async function requirePlanFeature(
  orgId: string,
  feature: PlanFeature,
): Promise<
  { ok: true } | { ok: false; error: string; requiredPlan: PlanId | null }
> {
  const v = await checkPlanFeature(orgId, feature);
  return v.ok
    ? { ok: true }
    : {
        ok: false,
        error: v.error ?? "Recurso indisponível no seu plano.",
        requiredPlan: v.requiredPlan,
      };
}
