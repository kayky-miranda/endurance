import "server-only";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { TRIAL_DAYS, primeiraCobrancaEm } from "./billing";
import { termosParaContratarComRecuo } from "./plan-contract";
import { resolveBillingProvider, type CardInput } from "./billing-provider";
import { isValidBillingDocument, onlyDigits } from "./billing-document";

/**
 * Contratação que conclui o cadastro: plano escolhido + cartão + teste de 7
 * dias.
 *
 * A ordem importa e é deliberada:
 *
 *   1. cria a assinatura no gateway COM o cartão e vencimento em D+7
 *      — é esse pedido que valida o cartão; recusado, nada acontece aqui
 *   2. só então grava trialing + trialEndsAt no nosso banco
 *
 * Invertendo os dois, uma recusa do gateway deixaria uma conta liberada sem
 * assinatura lá: o cliente usaria 7 dias e nunca seria cobrado, e o erro só
 * apareceria no fechamento do mês.
 *
 * O número do cartão não é persistido em lugar nenhum. Ele sai do formulário,
 * atravessa este processo dentro do pedido ao gateway e é esquecido; o que
 * fica no banco são bandeira, últimos quatro dígitos e o token devolvido.
 */

export interface ContratarResult {
  ok: boolean;
  error?: string;
  /** Recusa do cartão: o cliente corrige e tenta de novo, sem refazer nada. */
  recusado?: boolean;
  /** O CPF/CNPJ do responsável falta — a interface precisa pedi-lo antes. */
  needsDocument?: boolean;
  slug?: string;
  trialEndsAt?: Date;
  primeiraCobrancaEm?: Date;
  valorMensal?: number;
  cardBrand?: string;
  cardLast4?: string;
}

export async function contratarComCartao(
  orgId: string,
  cartao: Omit<CardInput, "holderCpfCnpj"> & { holderCpfCnpj?: string },
  contatoEmail: string,
): Promise<ContratarResult> {
  const [org, sub, fiscal] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true, slug: true },
    }),
    prisma.subscription.findUnique({ where: { organizationId: orgId } }),
    prisma.fiscalConfig.findUnique({
      where: { organizationId: orgId },
      select: { cnpj: true },
    }),
  ]);

  // Já contratou: não repetir. Chamada repetida (duplo clique, reenvio de
  // formulário, voltar no navegador) não pode criar uma segunda assinatura no
  // gateway — seriam duas cobranças no dia 7.
  if (sub?.paymentMethodAt)
    return { ok: false, error: "Esta conta já tem um cartão cadastrado." };

  // O plano vem do que foi escolhido na etapa anterior, nunca do cliente nesta
  // chamada: aceitar o id aqui deixaria alguém contratar o plano caro pagando
  // o barato.
  const contrato = sub?.pendingPlan
    ? await termosParaContratarComRecuo(sub.pendingPlan)
    : null;
  if (!contrato || contrato.recorrenteCents <= 0)
    return { ok: false, error: "Escolha um plano antes de informar o cartão." };
  const plano = contrato.termos;

  const doc = cartao.holderCpfCnpj || sub?.billingDocument || fiscal?.cnpj || "";
  if (!isValidBillingDocument(doc))
    return {
      ok: false,
      needsDocument: true,
      error:
        "Informe um CPF ou CNPJ válido do responsável pela conta para continuar.",
    };

  const provider = resolveBillingProvider();
  if (!provider.external)
    return { ok: false, error: "Gateway de cobrança não configurado." };

  // Tentativa anterior que criou assinatura no gateway e falhou depois deixaria
  // uma assinatura órfã cobrando. Cancela antes de criar a próxima.
  if (sub?.asaasSubscriptionId) {
    const r = await provider.cancelSubscription(sub.asaasSubscriptionId);
    if (!r.ok)
      logger.warn("Contratação: assinatura anterior não cancelada", {
        orgId,
        subscriptionId: sub.asaasSubscriptionId,
      });
  }

  // O gateway recebe só a parte FIXA. Num plano híbrido o percentual sobre o
  // faturamento é calculado no fechamento e aparece na fatura do cliente, mas
  // ainda não tem caminho de cobrança automática — depende da etapa 1.9,
  // parada por credencial. Ver BLOCKERS B9.
  const criada = await provider.createSubscription({
    orgId,
    planId: plano.planId,
    valueMonthly: contrato.recorrenteCents / 100,
    customer: {
      name: org?.name ?? "Cliente ENDURANCE",
      email: contatoEmail,
      cpfCnpj: onlyDigits(doc),
    },
    method: "CREDIT_CARD",
    trialDays: TRIAL_DAYS,
    card: { ...cartao, holderCpfCnpj: onlyDigits(doc) },
  });

  if (!criada.ok || !criada.subscriptionId) {
    // Recusa não é erro de sistema: é resposta esperada do gateway, e o
    // cadastro continua exatamente onde estava para o cliente tentar de novo.
    if (criada.declined)
      logger.info("Contratação: cartão recusado pelo gateway", { orgId });
    else
      logger.exception(
        "Contratação: falha ao criar assinatura",
        new Error(criada.error ?? "erro desconhecido"),
        { orgId },
      );
    return {
      ok: false,
      recusado: criada.declined,
      error:
        criada.error ??
        "Não consegui confirmar o cartão. Confira os dados e tente de novo.",
    };
  }

  // A data da primeira cobrança vem do GATEWAY quando ele a informa. Usar
  // sempre a nossa conta arriscaria mostrar ao cliente uma data diferente da
  // que ele será cobrado — por fuso ou por regra de dia útil do gateway.
  const agora = new Date();
  const fimDoTeste = criada.firstChargeAt ?? primeiraCobrancaEm(agora);

  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: {
      plan: plano.planId,
      // A assinatura nasce amarrada à VERSÃO vendida. Sem isto o contrato
      // aponta para lugar nenhum e a cobrança recai no catálogo TypeScript,
      // onde Flex não existe — o cliente pagaria R$ 149,90 e o portal diria
      // "Plano atual: Teste, grátis" (D16).
      planVersionId: plano.planVersionId,
      planRefId: contrato.planRefId,
      status: "trialing",
      seats: plano.entitlements.seats,
      trialEndsAt: fimDoTeste,
      currentPeriodStart: agora,
      currentPeriodEnd: fimDoTeste,
      paymentMethodAt: agora,
      firstChargeAt: fimDoTeste,
      cardBrand: criada.cardBrand ?? "",
      cardLast4: criada.cardLast4 ?? "",
      billingDocument: onlyDigits(doc),
      asaasCustomerId: criada.customerId ?? null,
      asaasSubscriptionId: criada.subscriptionId,
      // pendingPlan zerado: o plano escolhido JÁ está valendo. Deixá-lo aqui
      // faria a máquina de etapas continuar achando que falta pagar.
      pendingPlan: null,
      cancelAtPeriodEnd: false,
      pastDueSince: null,
    },
  });

  logger.info("Cadastro concluído com cartão", {
    orgId,
    plano: plano.planId,
    versao: plano.versao,
    parteVariavel: contrato.temParteVariavel,
    trialEndsAt: fimDoTeste.toISOString(),
  });

  return {
    ok: true,
    slug: org?.slug,
    trialEndsAt: fimDoTeste,
    primeiraCobrancaEm: fimDoTeste,
    valorMensal: contrato.recorrenteCents / 100,
    cardBrand: criada.cardBrand,
    cardLast4: criada.cardLast4,
  };
}

/**
 * Cancelamento durante o teste — não pode haver cobrança nenhuma.
 *
 * Não basta marcar `cancelAtPeriodEnd`: a assinatura continuaria viva no
 * gateway e cobraria no dia 7. É preciso cancelar LÁ, e é isso que esta função
 * faz antes de tocar no nosso banco.
 */
export async function cancelarDuranteTeste(
  orgId: string,
): Promise<{ ok: boolean; error?: string }> {
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: { status: true, asaasSubscriptionId: true },
  });
  if (!sub) return { ok: false, error: "Assinatura não encontrada." };
  if (sub.status !== "trialing")
    return { ok: false, error: "Esta conta não está em período de teste." };

  if (sub.asaasSubscriptionId) {
    const provider = resolveBillingProvider();
    const r = await provider.cancelSubscription(sub.asaasSubscriptionId);
    if (!r.ok) {
      // Falhar aqui e cancelar só do nosso lado deixaria a cobrança agendada no
      // gateway: o cliente veria "cancelado" na tela e seria cobrado mesmo
      // assim. Melhor recusar e deixar ele tentar de novo.
      logger.exception(
        "Cancelamento no teste: gateway recusou",
        new Error(r.error ?? "erro desconhecido"),
        { orgId },
      );
      return {
        ok: false,
        error: "Não consegui cancelar no gateway. Tente de novo em instantes.",
      };
    }
  }

  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: {
      status: "canceled",
      cancelAtPeriodEnd: false,
      asaasSubscriptionId: null,
      trialEndsAt: null,
      firstChargeAt: null,
    },
  });

  logger.info("Teste cancelado antes da cobrança", { orgId });
  return { ok: true };
}
