import "server-only";
import { prisma } from "@/lib/db";
import { planById, type PlanId } from "./billing";

/**
 * Onde o cadastro parou.
 *
 * Fonte ÚNICA da resposta "esta conta já pode entrar no sistema?". O portão do
 * `/espaco` e a retomada do cadastro leem daqui; se cada um decidisse por
 * conta própria, um dia discordariam e existiria uma porta destrancada.
 *
 * O estado não é um campo novo: ele é lido do que a assinatura já guarda.
 *
 *   status = incomplete, pendingPlan vazio  → falta escolher o plano
 *   status = incomplete, pendingPlan cheio  → falta o cartão
 *   qualquer outro status                   → cadastro concluído
 *
 * `pendingPlan` já existia para troca de plano de cliente pagante. Usar o
 * mesmo campo aqui não confunde os dois casos porque `incomplete` só acontece
 * antes do primeiro pagamento — depois disso a conta nunca volta a esse
 * estado.
 */

export type EtapaPendente = "plano" | "pagamento";

export interface EstadoDoCadastro {
  /** Null quando não falta nada: a conta pode entrar. */
  pendente: EtapaPendente | null;
  /** Plano escolhido na etapa 2, quando já houve escolha. */
  planoEscolhido: PlanId | null;
}

/** Para onde mandar quem ainda não terminou. */
export const ROTA_DA_ETAPA: Record<EtapaPendente, string> = {
  plano: "/onboarding/plano",
  pagamento: "/onboarding/pagamento",
};

export async function estadoDoCadastro(
  orgId: string,
): Promise<EstadoDoCadastro> {
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: { status: true, pendingPlan: true },
  });

  // Sem assinatura a conta é anterior a este fluxo — não prende ninguém.
  if (!sub) return { pendente: null, planoEscolhido: null };
  if (sub.status !== "incomplete")
    return { pendente: null, planoEscolhido: null };

  // Plano precisa continuar existindo e sendo contratável. Se o catálogo
  // mudar entre a escolha e o pagamento, o cliente volta a escolher em vez de
  // pagar por algo que saiu do ar.
  const plano = sub.pendingPlan ? planById(sub.pendingPlan) : undefined;
  const valido = Boolean(plano && plano.priceMonthly && !plano.contactSales);

  return {
    pendente: valido ? "pagamento" : "plano",
    planoEscolhido: valido ? (plano!.id as PlanId) : null,
  };
}

/** Planos que o cliente pode contratar sozinho na etapa de escolha. */
export function planosContrataveis() {
  // O card "Teste" não entra: os 7 dias grátis não são um plano, são uma
  // condição do plano escolhido. Oferecê-lo como opção faria o cliente
  // escolher "Teste" e depois descobrir que precisa escolher de novo.
  return ["professional", "business", "enterprise"]
    .map((id) => planById(id))
    .filter(
      (p): p is NonNullable<typeof p> =>
        Boolean(p && p.priceMonthly && !p.contactSales),
    );
}
