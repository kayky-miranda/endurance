import "server-only";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { TRIAL_DAYS, primeiraCobrancaEm } from "./billing";
import { termosParaContratarComRecuo } from "./plan-contract";
import {
  resolveBillingProvider,
  type AssinaturaNoGateway,
  type CardInput,
  type CreateSubscriptionResult,
} from "./billing-provider";
import { hit } from "@/lib/rate-limit";

/** Pausa entre as conferências depois de uma resposta perdida. */
const ESPERA_MS = process.env.NODE_ENV === "test" ? 1 : 2000;

const SEM_RESPOSTA =
  "O provedor de pagamento não respondeu a tempo. Nada foi cobrado em dobro: tente de novo em instantes, com o mesmo cartão.";

/** Assinatura que já existe no gateway, no formato de uma recém-criada. */
function deAssinatura(g: AssinaturaNoGateway): CreateSubscriptionResult {
  return {
    ok: true,
    subscriptionId: g.id,
    customerId: g.customerId,
    firstChargeAt: /^\d{4}-\d{2}-\d{2}$/.test(g.nextDueDate) ? new Date(`${g.nextDueDate}T12:00:00-03:00`) : undefined,
    cardBrand: g.cardBrand,
    cardLast4: g.cardLast4,
  };
}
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

  // Uma tentativa por vez por empresa: dois cliques simultâneos não podem
  // os dois concluir que "não existe assinatura" e criar duas.
  if (!(await hit(`contratando:${orgId}`, 1, 30_000)).ok)
    return {
      ok: false,
      error: "Seu cartão ainda está sendo confirmado. Aguarde alguns segundos antes de tentar de novo.",
    };

  // O que já existe no gateway para esta empresa. Uma tentativa anterior pode
  // ter criado a assinatura e perdido a resposta (tempo esgotado, rede):
  // criar outra seria cobrar o cliente duas vezes. Sem conseguir conferir,
  // não se cria às cegas.
  const valorC = contrato.recorrenteCents;
  const conferir = async () => {
    const r = await provider.listarAssinaturasAtivas(orgId);
    return r.ok ? r.lista : null;
  };
  const reaproveitavel = (l: AssinaturaNoGateway[]) =>
    l.find((g) => g.billingType === "CREDIT_CARD" && g.valueCents === valorC);
  const ativas = await conferir();
  if (!ativas) {
    logger.warn("Contratação: não foi possível listar assinaturas no gateway", { orgId });
    return { ok: false, error: SEM_RESPOSTA };
  }

  let criada: CreateSubscriptionResult | null = null;
  const achada = reaproveitavel(ativas);
  if (achada) {
    criada = deAssinatura(achada);
    logger.warn("Contratação: assinatura de tentativa anterior reaproveitada", { orgId, subscriptionId: achada.id });
  }

  // Sobras (outro plano, outro valor, ou a anterior registrada aqui): cancela
  // antes de criar, para não deixar cobrança órfã.
  const sobras = new Set(ativas.filter((g) => g.id !== achada?.id).map((g) => g.id));
  if (sub?.asaasSubscriptionId && sub.asaasSubscriptionId !== achada?.id) sobras.add(sub.asaasSubscriptionId);
  for (const id of sobras) {
    const r = await provider.cancelSubscription(id);
    if (!r.ok) logger.warn("Contratação: assinatura anterior não cancelada", { orgId, subscriptionId: id });
  }

  if (!criada) {
    // O gateway recebe só a parte FIXA. Num plano híbrido o percentual sobre o
    // faturamento é calculado no fechamento e aparece na fatura do cliente, mas
    // ainda não tem caminho de cobrança automática — depende da etapa 1.9,
    // parada por credencial. Ver BLOCKERS B9.
    criada = await provider.createSubscription({
      orgId,
      planId: plano.planId,
      valueMonthly: valorC / 100,
      customer: {
        name: org?.name ?? "Cliente ENDURANCE",
        email: contatoEmail,
        cpfCnpj: onlyDigits(doc),
      },
      method: "CREDIT_CARD",
      trialDays: TRIAL_DAYS,
      card: { ...cartao, holderCpfCnpj: onlyDigits(doc) },
    });
    // Resposta perdida: o gateway pode ter criado. Confere antes de dizer que
    // falhou — senão a próxima tentativa do cliente criaria a segunda.
    for (let k = 0; criada.incerto && k < 3; k++) {
      await new Promise((r) => setTimeout(r, ESPERA_MS * (k + 1)));
      const g = reaproveitavel((await conferir()) ?? []);
      if (g) {
        logger.warn("Contratação: assinatura criada apesar da resposta perdida", { orgId, subscriptionId: g.id });
        criada = deAssinatura(g);
      }
    }
  }

  if (!criada.ok || !criada.subscriptionId) {
    // Recusa não é erro de sistema: é resposta esperada do gateway, e o
    // cadastro continua exatamente onde estava para o cliente tentar de novo.
    if (criada.declined)
      logger.info("Contratação: cartão recusado pelo gateway", { orgId });
    else
      logger.exception(
        "Contratação: falha ao criar assinatura",
        new Error(criada.error ?? "erro desconhecido"),
        { orgId, incerto: Boolean(criada.incerto) },
      );
    return {
      ok: false,
      recusado: criada.declined,
      // "network" ou o texto cru do gateway não dizem ao cliente o que fazer.
      error: criada.incerto
        ? SEM_RESPOSTA
        : criada.declined
          ? (criada.error ?? "Cartão recusado. Confira os dados ou use outro cartão.")
          : "Não consegui confirmar o cartão. Confira os dados e tente de novo.",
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
