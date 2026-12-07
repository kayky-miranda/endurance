import "server-only";
import { prisma } from "@/lib/db";
import { money } from "@/lib/endurance/money";
import { resolveBillingProvider } from "@/lib/endurance/billing-provider";
import { logger } from "@/lib/logger";
import {
  PLAN_CATALOG,
  planById,
  isPaidPlan,
  nextPeriodEnd,
  asPlanId,
  planLabel,
  type PlanId,
  type SubStatus,
  type BillingView,
  type InvoiceView,
} from "@/lib/endurance/billing";
import {
  isValidBillingDocument,
  onlyDigits,
} from "@/lib/endurance/billing-document";
import { condicoesDaAssinatura } from "@/lib/endurance/plan-store";

/** Estado padrão de quem nunca mexeu na assinatura: Starter em teste. */
function defaultBilling(): BillingView {
  const starter = planById("starter")!;
  return {
    plan: "starter",
    planIdReal: "starter",
    planName: starter.name,
    planPriceCents: Math.round((starter.priceMonthly ?? 0) * 100),
    status: "trialing",
    seats: starter.seats,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialEndsAt: null,
    virtual: true,
    pendingPlan: null,
    billingDocument: "",
    temCartao: false,
    cardBrand: "",
    cardLast4: "",
    primeiraCobrancaEm: null,
  };
}

/**
 * Carrega a assinatura (e faturas) de um espaço para exibição. Não escreve no
 * banco: se ainda não existir linha, devolve um default virtual (Starter/teste).
 * A linha real é materializada na primeira troca de plano.
 */
export async function loadBilling(
  org: string,
): Promise<{ billing: BillingView; invoices: InvoiceView[] }> {
  const [sub, invoices] = await Promise.all([
    prisma.subscription.findUnique({ where: { organizationId: org } }),
    prisma.invoice.findMany({
      where: { organizationId: org },
      orderBy: { issuedAt: "desc" },
      take: 24,
      include: { lines: { orderBy: { ordem: "asc" } } },
    }),
  ]);

  // Nome e preço vêm dos TERMOS, não do catálogo pelo nome do plano: é a
  // mesma fonte que precifica a fatura, então a tela não pode discordar dela.
  const termos = sub ? await condicoesDaAssinatura(sub) : null;

  // Nome de exibição de cada plano faturado, do banco. Uma consulta para todas
  // as faturas, em vez de uma por linha.
  const nomeDoPlano = new Map(
    (
      await prisma.plan.findMany({
        where: { id: { in: [...new Set(invoices.map((i) => i.plan))] } },
        select: { id: true, name: true },
      })
    ).map((p) => [p.id, p.name]),
  );

  const billing: BillingView = sub
    ? {
        plan: asPlanId(sub.plan),
        planIdReal: sub.plan,
        planName: termos?.planName ?? planLabel(sub.plan),
        planPriceCents: termos?.condicoes.mensalidadeCents ?? 0,
        status: sub.status as SubStatus,
        seats: sub.seats,
        currentPeriodEnd: sub.currentPeriodEnd.toISOString(),
        cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
        trialEndsAt: sub.trialEndsAt ? sub.trialEndsAt.toISOString() : null,
        virtual: false,
        pendingPlan: sub.pendingPlan ? asPlanId(sub.pendingPlan) : null,
        billingDocument: sub.billingDocument,
        temCartao: Boolean(sub.paymentMethodAt),
        cardBrand: sub.cardBrand,
        cardLast4: sub.cardLast4,
        primeiraCobrancaEm: sub.firstChargeAt
          ? sub.firstChargeAt.toISOString()
          : null,
      }
    : defaultBilling();

  return {
    billing,
    invoices: invoices.map((i) => ({
      id: i.id,
      number: i.number,
      plan: asPlanId(i.plan),
      planName: nomeDoPlano.get(i.plan) ?? planLabel(i.plan),
      amount: money(i.amount),
      status: i.status,
      periodStart: i.periodStart.toISOString(),
      periodEnd: i.periodEnd.toISOString(),
      issuedAt: i.issuedAt.toISOString(),
      lines: i.lines.map((l) => ({
        kind: l.kind,
        descricao: l.descricao,
        quantidade: l.quantidade,
        unitarioCents: l.unitarioCents,
        totalCents: l.totalCents,
      })),
      creditoAplicadoCents: i.creditoAplicadoCents,
      vendasElegiveisCents: i.vendasElegiveisCents,
    })),
  };
}

/** Gera um número de fatura humano: AAAA-NNNN sequencial por ano/organização. */
async function nextInvoiceNumber(org: string): Promise<string> {
  const year = new Date().getFullYear();
  const start = new Date(year, 0, 1);
  const count = await prisma.invoice.count({
    where: { organizationId: org, issuedAt: { gte: start } },
  });
  return `${year}-${String(count + 1).padStart(4, "0")}`;
}

/** Dados da fatura menos o que `emitirFatura` resolve sozinho. */
interface DadosDaFatura {
  subscriptionId: string;
  plan: string;
  amount: number;
  status: string;
  periodStart: Date;
  periodEnd: Date;
  paidAt: Date | null;
}

/**
 * Emite a fatura resolvendo o número na hora, repetindo se ele já tiver sido
 * tomado.
 *
 * `count()+1` é inerentemente sujeito a corrida: duas emissões simultâneas na
 * mesma empresa contam a mesma coisa e pedem o mesmo número. Quem garante a
 * unicidade é o índice único em (organizationId, number) — sem ele, as duas
 * gravariam e a empresa ficaria com duas faturas "2026-0003", que é problema
 * contábil, não cosmético. Aqui só tratamos a recusa do índice: conta de novo
 * e tenta o número seguinte.
 */
async function emitirFatura(org: string, dados: DadosDaFatura): Promise<void> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      await prisma.invoice.create({
        data: {
          ...dados,
          organizationId: org,
          number: await nextInvoiceNumber(org),
        },
      });
      return;
    } catch (e) {
      // Mesmo idioma de quotations.ts e requisitions.ts.
      if ((e as { code?: string }).code === "P2002" && tentativa < 4) continue;
      throw e;
    }
  }
}

export type ChangePlanResult =
  { ok: true; plan: PlanId; invoiced: boolean } | { ok: false; error: string };

/**
 * Troca o plano do espaço (upsert da assinatura) e, para planos pagos, emite
 * uma fatura interna do novo ciclo. Imediato — sem provedor de pagamento.
 */
export async function changePlan(
  org: string,
  rawPlan: string,
): Promise<ChangePlanResult> {
  const plan = planById(rawPlan);
  if (!plan) return { ok: false, error: "Plano inválido." };
  if (plan.contactSales)
    return {
      ok: false,
      error: "O plano Enterprise é contratado com o time de vendas.",
    };

  const seats = plan.seats > 0 ? plan.seats : 9999;
  const now = new Date();
  const periodEnd = nextPeriodEnd(now);

  const sub = await prisma.subscription.upsert({
    where: { organizationId: org },
    create: {
      organizationId: org,
      plan: plan.id,
      status: "active",
      seats,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
    },
    update: {
      plan: plan.id,
      status: "active",
      seats,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
    },
  });

  let invoiced = false;
  if (isPaidPlan(plan.id)) {
    await emitirFatura(org, {
      subscriptionId: sub.id,
      plan: plan.id,
      amount: plan.priceMonthly ?? 0,
      status: "paga",
      periodStart: now,
      periodEnd,
      paidAt: now,
    });
    invoiced = true;
  }

  return { ok: true, plan: plan.id, invoiced };
}

export type CheckoutResult =
  | { ok: true; redirectUrl: string | null }
  /** Sinaliza à tela que o caminho é PEDIR o CPF/CNPJ, não só exibir o erro. */
  | { ok: false; error: string; needsDocument?: boolean };

/**
 * Inicia a assinatura de um plano pago via gateway externo (Asaas): cria a
 * cobrança recorrente, guarda as referências do gateway e devolve o link do
 * checkout hospedado para o cliente pagar a 1ª cobrança.
 *
 * IMPORTANTE: aqui só registramos a INTENÇÃO (`pendingPlan`) — o plano e o
 * status do espaço NÃO mudam neste momento. Quem promove o plano é o webhook
 * (`applyGatewayEvent`), somente após o Asaas confirmar o pagamento
 * (PAYMENT_CONFIRMED/RECEIVED). Se o usuário fechar o checkout sem pagar,
 * nada muda na conta dele.
 */
export async function createExternalSubscription(
  org: string,
  rawPlan: string,
  contactEmail: string,
): Promise<CheckoutResult> {
  const plan = planById(rawPlan);
  if (!plan) return { ok: false, error: "Plano inválido." };
  if (plan.contactSales)
    return { ok: false, error: "O plano Enterprise é contratado com vendas." };
  if (!isPaidPlan(plan.id) || plan.priceMonthly == null)
    return { ok: false, error: "Este plano não é cobrado." };

  const provider = resolveBillingProvider();
  if (!provider.external)
    return { ok: false, error: "Gateway de cobrança não configurado." };

  const [organization, fiscal, existing] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: org },
      select: { name: true },
    }),
    prisma.fiscalConfig.findUnique({
      where: { organizationId: org },
      select: { cnpj: true },
    }),
    prisma.subscription.findUnique({ where: { organizationId: org } }),
  ]);
  // O documento de COBRANÇA tem precedência; o fiscal entra como retaguarda
  // para quem já preenchia a aba Fiscal antes desta separação existir — assim
  // nenhum cliente atual precisa redigitar nada para continuar assinando.
  const raw = existing?.billingDocument || fiscal?.cnpj || "";
  if (!isValidBillingDocument(raw))
    return {
      ok: false,
      error:
        "Informe um CPF ou CNPJ válido do responsável pela conta para continuar.",
      needsDocument: true,
    };
  const cpfCnpj = onlyDigits(raw);

  const created = await provider.createSubscription({
    orgId: org,
    planId: plan.id,
    valueMonthly: plan.priceMonthly,
    customer: {
      name: organization?.name ?? "Cliente ENDURANCE",
      email: contactEmail,
      cpfCnpj,
    },
  });
  if (!created.ok || !created.subscriptionId)
    return {
      ok: false,
      error: created.error ?? "Falha ao criar a assinatura no gateway.",
    };

  // Um checkout novo substitui a assinatura anterior no gateway (se houver):
  // cancela a antiga para não deixar cobrança órfã/duplicada rodando no Asaas.
  if (
    existing?.asaasSubscriptionId &&
    existing.asaasSubscriptionId !== created.subscriptionId
  ) {
    const c = await provider.cancelSubscription(existing.asaasSubscriptionId);
    if (!c.ok)
      logger.warn("Falha ao cancelar assinatura anterior no gateway", {
        org,
        subscriptionId: existing.asaasSubscriptionId,
        error: c.error,
      });
  }

  // Materializa/atualiza a linha SEM tocar em plan/status/seats/período — só a
  // intenção (pendingPlan) e as referências do gateway.
  const now = new Date();
  await prisma.subscription.upsert({
    where: { organizationId: org },
    create: {
      organizationId: org,
      // Espaço que nunca teve assinatura entra com o default (Starter em
      // teste) — o plano pago só vale depois do pagamento confirmado.
      plan: "starter",
      status: "trialing",
      seats: planById("starter")!.seats,
      currentPeriodStart: now,
      currentPeriodEnd: nextPeriodEnd(now),
      cancelAtPeriodEnd: false,
      pendingPlan: plan.id,
      asaasCustomerId: created.customerId ?? null,
      asaasSubscriptionId: created.subscriptionId,
    },
    update: {
      pendingPlan: plan.id,
      asaasCustomerId: created.customerId ?? null,
      asaasSubscriptionId: created.subscriptionId,
    },
  });

  return { ok: true, redirectUrl: created.invoiceUrl ?? null };
}

export type GatewayEventResult = {
  /** Quantas assinaturas foram alteradas (0 = evento sem correspondência). */
  rows: number;
  /** O evento promoveu um pendingPlan a plano efetivo. */
  activatedPlan: PlanId | null;
  /** O evento marcou uma assinatura ativa como inadimplente (para dunning). */
  becamePastDue: boolean;
};

/**
 * Aplica um evento do gateway (chamado pelo webhook, após validar o token).
 * É o ÚNICO ponto que promove plano por pagamento — o checkout nunca o faz.
 *
 * Idempotente por construção: o pendingPlan é limpo na ativação, então um
 * webhook reentregue (o Asaas reenvia até receber 200, e CONFIRMED/RECEIVED
 * chegam em dupla para a mesma cobrança) não reaplica o plano nem emite
 * fatura duplicada — cai no caminho de renovação, que é determinístico.
 */
export async function applyGatewayEvent(
  org: string,
  status: SubStatus,
): Promise<GatewayEventResult> {
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: org },
  });
  if (!sub) return { rows: 0, activatedPlan: null, becamePastDue: false };

  const now = new Date();

  if (status === "active") {
    const pending = sub.pendingPlan ? planById(sub.pendingPlan) : undefined;

    if (pending) {
      // 1º pagamento do checkout confirmado → promove o plano pendente.
      const seats = pending.seats > 0 ? pending.seats : 9999;
      const periodEnd = nextPeriodEnd(now);
      const applied = await prisma.subscription.updateMany({
        // Guarda de idempotência: só aplica se o pendingPlan ainda é este.
        where: { organizationId: org, pendingPlan: sub.pendingPlan },
        data: {
          plan: pending.id,
          status: "active",
          seats,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: false,
          trialEndsAt: null,
          pendingPlan: null,
          // Pagou: se havia carência correndo, ela some.
          pastDueSince: null,
        },
      });
      if (applied.count > 0) {
        await emitirFatura(org, {
          subscriptionId: sub.id,
          plan: pending.id,
          amount: pending.priceMonthly ?? 0,
          status: "paga",
          periodStart: now,
          periodEnd,
          paidAt: now,
        });
        return { rows: 1, activatedPlan: pending.id, becamePastDue: false };
      }
      // Outro webhook aplicou primeiro — segue como renovação (abaixo).
    }

    // Renovação (ou reentrega do evento): confirma o status e avança o ciclo.
    await prisma.subscription.update({
      where: { organizationId: org },
      data: {
        status: "active",
        currentPeriodStart: now,
        currentPeriodEnd: nextPeriodEnd(now),
        // Renovação em dia encerra qualquer carência pendente.
        pastDueSince: null,
      },
    });
    return { rows: 1, activatedPlan: null, becamePastDue: false };
  }

  // past_due/canceled com checkout pendente = o usuário desistiu ou a 1ª
  // cobrança venceu sem pagamento. O plano atual fica intacto — só limpamos a
  // intenção e cancelamos a assinatura órfã no gateway (best-effort).
  if (sub.pendingPlan) {
    if (sub.asaasSubscriptionId) {
      const provider = resolveBillingProvider();
      if (provider.external) {
        const c = await provider.cancelSubscription(sub.asaasSubscriptionId);
        if (!c.ok)
          logger.warn("Falha ao cancelar checkout abandonado no gateway", {
            org,
            error: c.error,
          });
      }
    }
    await prisma.subscription.update({
      where: { organizationId: org },
      data: { pendingPlan: null, asaasSubscriptionId: null },
    });
    return { rows: 1, activatedPlan: null, becamePastDue: false };
  }

  // Assinatura já ativa que atrasou/cancelou de verdade.
  const wasActive = sub.status === "active";
  await prisma.subscription.update({
    where: { organizationId: org },
    data:
      status === "canceled"
        ? { status, cancelAtPeriodEnd: true }
        : {
            status,
            // Marca o início da carência SÓ na primeira falha (`wasActive`) —
            // uma segunda notificação do gateway sobre a mesma pendência não
            // pode reiniciar o relógio, senão a carência nunca terminaria.
            ...(status === "past_due" && wasActive
              ? { pastDueSince: now }
              : {}),
          },
  });
  return {
    rows: 1,
    activatedPlan: null,
    becamePastDue: status === "past_due" && wasActive,
  };
}

/**
 * Agenda (ou desfaz) o cancelamento ao fim do ciclo. Mantém o acesso até o fim
 * do período já pago — comportamento padrão de assinaturas SaaS.
 */
export async function setCancelAtPeriodEnd(
  org: string,
  cancel: boolean,
): Promise<{ ok: boolean; error?: string }> {
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: org },
  });
  if (!sub)
    return { ok: false, error: "Nenhuma assinatura ativa para cancelar." };

  // Cancela também no gateway para parar as cobranças futuras (o acesso local
  // segue até o fim do ciclo já pago). Best-effort: não trava o cancelamento.
  if (cancel && sub.asaasSubscriptionId) {
    const provider = resolveBillingProvider();
    if (provider.external) {
      const c = await provider.cancelSubscription(sub.asaasSubscriptionId);
      if (!c.ok)
        logger.warn("Falha ao cancelar assinatura no gateway", {
          org,
          error: c.error,
        });
    }
  }

  await prisma.subscription.update({
    where: { organizationId: org },
    data: { cancelAtPeriodEnd: cancel },
  });
  return { ok: true };
}

/** Catálogo de planos exposto para conveniência das telas server-side. */
export { PLAN_CATALOG };
