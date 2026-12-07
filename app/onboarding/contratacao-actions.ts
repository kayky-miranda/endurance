"use server";

import { prisma } from "@/lib/db";
import { termosParaContratarComRecuo } from "@/lib/endurance/plan-contract";
import { getSession } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { hit, clientIp } from "@/lib/rate-limit";
import { planById } from "@/lib/endurance/billing";
import { estadoDoCadastro } from "@/lib/endurance/cadastro-etapas";
import { contratarComCartao } from "@/lib/endurance/trial-cartao";
import { logActivity } from "@/lib/endurance/activity-log";

/**
 * Etapas 3 e 4 do cadastro: escolher o plano e confirmar a contratação.
 *
 * Rodam com a conta já criada (etapa 1), então têm sessão. O que elas NÃO
 * podem presumir é a ordem: alguém pode chamar a ação do cartão direto, sem
 * passar pela escolha do plano. Por isso cada uma confere o estado no banco em
 * vez de confiar no que a tela mandou.
 */

type R = { ok: boolean; error?: string };

/** Etapa 3: guarda o plano escolhido. Nada é cobrado aqui. */
export async function escolherPlanoAction(planId: string): Promise<R> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Sessão expirada. Entre de novo." };

  // Valida contra a VITRINE do servidor, que é a oferta pública: o id vem do
  // cliente, e sem isto daria para mandar um plano que não existe, um em
  // rascunho, um aposentado ou um de preço zero.
  const contrato = await termosParaContratarComRecuo(planId);
  if (!contrato)
    return { ok: false, error: "Plano indisponível para contratação." };

  const sub = await prisma.subscription.findUnique({
    where: { organizationId: session.org },
    select: { status: true },
  });
  if (!sub) return { ok: false, error: "Assinatura não encontrada." };

  // Conta que já concluiu o cadastro troca de plano pela tela de assinatura,
  // que cobra a diferença. Deixar passar por aqui seria trocar de plano de
  // graça.
  if (sub.status !== "incomplete")
    return { ok: false, error: "Este cadastro já foi concluído." };

  await prisma.subscription.update({
    where: { organizationId: session.org },
    data: { pendingPlan: contrato.termos.planId },
  });

  return { ok: true };
}

/** Volta para a escolha do plano sem perder nada do que já foi preenchido. */
export async function trocarPlanoAction(): Promise<R> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Sessão expirada. Entre de novo." };

  const sub = await prisma.subscription.findUnique({
    where: { organizationId: session.org },
    select: { status: true },
  });
  if (sub?.status !== "incomplete")
    return { ok: false, error: "Este cadastro já foi concluído." };

  await prisma.subscription.update({
    where: { organizationId: session.org },
    data: { pendingPlan: null },
  });
  return { ok: true };
}

/**
 * Dados do cartão que a interface envia.
 *
 * Nada disto é persistido: segue para o gateway dentro do pedido que cria a
 * assinatura e é esquecido. O `remoteIp` é acrescentado no servidor — o
 * gateway o exige para análise de fraude, e aceitá-lo do cliente permitiria
 * forjá-lo.
 */
export interface DadosCartao {
  holderName: string;
  number: string;
  expiryMonth: string;
  expiryYear: string;
  ccv: string;
  holderEmail: string;
  holderCpfCnpj: string;
  holderPostalCode: string;
  holderAddressNumber: string;
  holderPhone: string;
}

export interface ContratarResposta extends R {
  /** Recusa do cartão: dá para corrigir e reenviar sem refazer o cadastro. */
  recusado?: boolean;
  needsDocument?: boolean;
  slug?: string;
  primeiraCobrancaEm?: string;
  valorMensal?: number;
  cardBrand?: string;
  cardLast4?: string;
}

/** Etapa 4: confirma a contratação. É aqui que o cadastro termina. */
export async function contratarAction(
  cartao: DadosCartao,
): Promise<ContratarResposta> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Sessão expirada. Entre de novo." };

  // Sem limite este endpoint viraria um testador de cartões roubados: cada
  // tentativa é uma consulta real à bandeira.
  if (!(await hit(`contratar:${session.org}`, 6, 15 * 60_000)).ok)
    return {
      ok: false,
      error: "Muitas tentativas. Aguarde alguns minutos e tente de novo.",
    };

  // A ordem das etapas é conferida no banco, não na tela.
  const estado = await estadoDoCadastro(session.org);
  if (estado.pendente === "plano")
    return { ok: false, error: "Escolha um plano antes de informar o cartão." };
  if (estado.pendente === null)
    return { ok: false, error: "Este cadastro já foi concluído." };

  const ip = await clientIp();
  const r = await contratarComCartao(
    session.org,
    { ...cartao, remoteIp: ip },
    session.email,
  );

  if (!r.ok)
    return {
      ok: false,
      error: r.error,
      recusado: r.recusado,
      needsDocument: r.needsDocument,
    };

  try {
    await logActivity(
      session,
      "subscription.trial_started",
      `Contratou o plano ${estado.planoEscolhido} e iniciou o teste com cartão ${r.cardBrand ?? ""} ••••${r.cardLast4 ?? ""}`.trim(),
    );
  } catch (e) {
    // Trilha de auditoria não pode derrubar uma contratação já aceita pelo
    // gateway — o dinheiro é a parte séria, o registro é o acessório.
    logger.exception("Contratação: falha ao registrar atividade", e);
  }

  return {
    ok: true,
    slug: r.slug,
    primeiraCobrancaEm: r.primeiraCobrancaEm?.toISOString(),
    valorMensal: r.valorMensal,
    cardBrand: r.cardBrand,
    cardLast4: r.cardLast4,
  };
}
