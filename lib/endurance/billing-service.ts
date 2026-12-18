import "server-only";
import { proximoNumeroDeFatura } from "./invoice-number";
import { termosParaContratarComRecuo } from "./plan-contract";
import type { Prisma } from "@prisma/client";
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
import {
  condicoesDaAssinatura,
  termosDaVersao,
} from "@/lib/endurance/plan-store";

/**
 * Valor da fatura para exibição, em reais.
 *
 * `totalCents` é a verdade inteira que o motor de preço produz; `amount` é
 * um Decimal DERIVADO dele no fechamento, e nada no banco força os dois a
 * concordarem. Lendo só `amount`, qualquer divergência futura aparece como
 * "o sistema me mostrou um valor e cobrou outro" — na tela que o cliente tem
 * na mão.
 *
 * O recuo para `amount` é obrigatório e não é teórico: as faturas anteriores
 * ao fechamento por linhas (troca de plano, por exemplo) têm `totalCents`
 * zero e guardam o valor só no Decimal. Ler só os centavos mostraria
 * **R$ 0,00** nelas — foi exatamente o que aconteceu no painel de
 * administração antes do mesmo conserto.
 */
function valorDaFatura(i: { totalCents: number; amount: Prisma.Decimal | number | string }): number {
  return i.totalCents !== 0 ? i.totalCents / 100 : money(i.amount);
}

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
      amount: valorDaFatura(i),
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
 * Duas emissões simultâneas na mesma empresa leem o mesmo máximo e pedem o
 * mesmo número. Quem garante a unicidade é o índice único em
 * (organizationId, number) — sem ele, as duas gravariam e a empresa ficaria
 * com duas faturas "2026-0003", que é problema contábil, não cosmético.
 *
 * A tentativa entra como OFFSET. Antes, a repetição recalculava o mesmo
 * número (`count() + 1` com a mesma contagem) e colidia de novo: com um
 * buraco na sequência, cinco tentativas davam cinco recusas e uma exceção, e
 * a emissão parava de funcionar para aquela empresa sem voltar sozinha.
 */
async function emitirFatura(org: string, dados: DadosDaFatura): Promise<void> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      await prisma.invoice.create({
        data: {
          ...dados,
          organizationId: org,
          number: await proximoNumeroDeFatura(org, new Date(), tentativa),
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
  // `string` e não `PlanId`: os planos vêm do banco e "flex" não pertence à
  // união fechada do catálogo TypeScript. Converter com `asPlanId` aqui
  // normalizaria plano desconhecido para "starter" — o defeito da D5/D16, no
  // retorno de uma troca de plano.
  | { ok: true; plan: string; invoiced: boolean }
  | { ok: false; error: string };

/**
 * Troca o plano do espaço (upsert da assinatura) e, para planos pagos, emite
 * uma fatura interna do novo ciclo. Imediato — sem provedor de pagamento.
 */
export async function changePlan(
  org: string,
  rawPlan: string,
): Promise<ChangePlanResult> {
  // Pelos termos contratáveis, não por `planById`: o catálogo TypeScript não
  // conhece Flex, Growth nem Scale, e a troca responderia "Plano inválido"
  // para exatamente os planos que estão à venda.
  const contrato = await termosParaContratarComRecuo(rawPlan);
  if (!contrato) return { ok: false, error: "Plano inválido." };
  const plan = contrato.termos;

  const seats =
    plan.entitlements.seats > 0 ? plan.entitlements.seats : 9999;
  const now = new Date();
  const periodEnd = nextPeriodEnd(now);

  const sub = await prisma.subscription.upsert({
    where: { organizationId: org },
    create: {
      organizationId: org,
      plan: plan.planId,
      planVersionId: plan.planVersionId,
      planRefId: contrato.planRefId,
      status: "active",
      seats,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
    },
    update: {
      plan: plan.planId,
      planVersionId: plan.planVersionId,
      planRefId: contrato.planRefId,
      status: "active",
      seats,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
    },
  });

  let invoiced = false;
  if (contrato.recorrenteCents > 0) {
    await emitirFatura(org, {
      subscriptionId: sub.id,
      plan: plan.planId,
      amount: contrato.recorrenteCents / 100,
      status: "paga",
      periodStart: now,
      periodEnd,
      paidAt: now,
    });
    invoiced = true;
  }

  return { ok: true, plan: plan.planId, invoiced };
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
  const contrato = await termosParaContratarComRecuo(rawPlan);
  if (!contrato) return { ok: false, error: "Plano inválido." };
  if (contrato.recorrenteCents <= 0)
    return { ok: false, error: "Este plano não é cobrado." };
  const plan = contrato.termos;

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

  // Só a parte FIXA vai para o gateway. O percentual de um plano híbrido é
  // calculado no fechamento e ainda não tem cobrança automática — ver B9.
  const created = await provider.createSubscription({
    orgId: org,
    planId: plan.planId,
    valueMonthly: contrato.recorrenteCents / 100,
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
  // Inclui as que ninguém registrou: uma tentativa anterior cuja resposta se
  // perdeu deixava uma assinatura viva no gateway, gerando cobrança.
  const ativas = await provider.listarAssinaturasAtivas(org);
  const sobras = new Set(ativas.ok ? ativas.lista.map((g) => g.id) : []);
  if (existing?.asaasSubscriptionId) sobras.add(existing.asaasSubscriptionId);
  sobras.delete(created.subscriptionId);
  for (const id of sobras) {
    const c = await provider.cancelSubscription(id);
    if (!c.ok)
      logger.warn("Falha ao cancelar assinatura anterior no gateway", {
        org,
        subscriptionId: id,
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
      pendingPlan: plan.planId,
      // A versão é capturada AQUI, no checkout. Resolvê-la na confirmação do
      // pagamento promoveria o cliente para um reajuste cadastrado no meio
      // do caminho — preço diferente do que ele aceitou.
      pendingPlanVersionId: plan.planVersionId,
      asaasCustomerId: created.customerId ?? null,
      asaasSubscriptionId: created.subscriptionId,
    },
    update: {
      pendingPlan: plan.planId,
      pendingPlanVersionId: plan.planVersionId,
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
  /**
   * Slug do plano promovido, ou nulo quando o evento foi renovação.
   *
   * `string` e não `PlanId`: os planos vêm do banco. Converter com
   * `asPlanId` normalizaria desconhecido para "starter" e o webhook
   * registraria a ativação do plano errado (D5/D16).
   */
  activatedPlan: string | null;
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
    // A VERSÃO capturada no checkout tem precedência sobre a vigente: entre
    // abrir o checkout e o gateway confirmar, um reajuste pode ter entrado em
    // vigor, e promover o cliente para ele seria cobrar um preço que ele não
    // aceitou. `pendingPlanVersionId` nulo = contrato anterior a esta mudança
    // ou vindo do catálogo TypeScript; aí resolve-se o vigente, que é o
    // comportamento de antes.
    const pending = sub.pendingPlan
      ? ((sub.pendingPlanVersionId
          ? await termosDaVersao(sub.pendingPlanVersionId)
          : null) ??
        (await termosParaContratarComRecuo(sub.pendingPlan))?.termos ??
        null)
      : null;

    if (pending) {
      // 1º pagamento do checkout confirmado → promove o plano pendente.
      const seats =
        pending.entitlements.seats > 0 ? pending.entitlements.seats : 9999;
      // Só a parte fixa entra na fatura de ativação. O percentual é do
      // fechamento do ciclo, que ainda não aconteceu — cobrá-lo aqui seria
      // cobrar sobre um faturamento que não existe.
      const mensalidade =
        pending.condicoes.estrategia === "USAGE_BASED"
          ? 0
          : pending.condicoes.mensalidadeCents;
      const periodEnd = nextPeriodEnd(now);
      const applied = await prisma.subscription.updateMany({
        // Guarda de idempotência: só aplica se o pendingPlan ainda é este.
        where: { organizationId: org, pendingPlan: sub.pendingPlan },
        data: {
          plan: pending.planId,
          planVersionId: pending.planVersionId,
          // Só quando os termos vieram do banco: a FK exige a linha `Plan`,
          // que não existe para plano do catálogo TypeScript.
          planRefId: pending.origem === "banco" ? pending.planId : null,
          status: "active",
          seats,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: false,
          trialEndsAt: null,
          pendingPlan: null,
          pendingPlanVersionId: null,
          // Pagou: se havia carência correndo, ela some.
          pastDueSince: null,
        },
      });
      if (applied.count > 0) {
        await emitirFatura(org, {
          subscriptionId: sub.id,
          plan: pending.planId,
          amount: mensalidade / 100,
          status: "paga",
          periodStart: now,
          periodEnd,
          paidAt: now,
        });
        return { rows: 1, activatedPlan: pending.planId, becamePastDue: false };
      }
      // Outro webhook aplicou primeiro — segue como renovação (abaixo).
    }

    // Pagamento confirmado sem plano pendente.
    //
    // O PERÍODO de uma assinatura já cobrável é do FECHAMENTO DE CICLO, não
    // daqui. Antes este caminho girava o período a cada mensalidade paga — e
    // a mensalidade recorrente vence justamente na virada do ciclo. Se a
    // confirmação chegasse antes do cron das 05:00, o período ia para o mês
    // seguinte, o cron via "ciclo em andamento" e o ciclo que acabou NUNCA era
    // fechado: participação e excedentes daquele mês sumiam sem fatura. Ver
    // D53.
    //
    // Só o PRIMEIRO pagamento (saindo do teste, ou reativando uma conta
    // cancelada) abre o período pago: deixar o período do teste no lugar
    // faria o cron fechar um "ciclo" do teste grátis e cobrar participação
    // sobre as vendas dele.
    const jaCobravel = sub.status === "active" || sub.status === "past_due";
    await prisma.subscription.update({
      where: { organizationId: org },
      data: {
        status: "active",
        ...(jaCobravel
          ? {}
          : { currentPeriodStart: now, currentPeriodEnd: nextPeriodEnd(now) }),
        // Pagamento em dia encerra qualquer carência pendente.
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
