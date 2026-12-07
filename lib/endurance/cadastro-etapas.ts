import "server-only";
import { prisma } from "@/lib/db";
import { termosParaContratarComRecuo } from "./plan-contract";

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
  /**
   * Plano escolhido na etapa 2, quando já houve escolha.
   *
   * Passou de `PlanId` (a união fechada do catálogo TypeScript) para
   * `string`: os planos agora vêm do banco e "flex" não é um `PlanId`.
   * Manter o tipo fechado obrigaria a converter com `asPlanId`, que
   * normaliza desconhecido para "starter" — o defeito da D5/D16, aqui no
   * meio do cadastro.
   */
  planoEscolhido: string | null;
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

  // Plano precisa continuar existindo e sendo contratável AGORA. Com o
  // catálogo no banco isto deixou de ser hipotético: um administrador pode
  // aposentar um plano entre a escolha e o pagamento, e o cliente tem de
  // voltar a escolher em vez de pagar por uma oferta que saiu do ar.
  const contrato = sub.pendingPlan
    ? await termosParaContratarComRecuo(sub.pendingPlan)
    : null;

  return {
    pendente: contrato ? "pagamento" : "plano",
    planoEscolhido: contrato ? contrato.termos.planId : null,
  };
}

/**
 * Planos que o cliente pode contratar sozinho na etapa de escolha.
 *
 * Vem da vitrine, não de uma lista fixa de ids. A lista fixa
 * (`["professional", "business", "enterprise"]`) era o motivo de um plano
 * novo no banco não aparecer no cadastro por mais que estivesse publicado.
 *
 * O "Teste" não entra, e isso continua valendo: os 7 dias grátis são
 * condição do plano escolhido, não um plano — oferecê-lo como quarta opção
 * faria o cliente escolher e depois descobrir que precisa escolher de novo.
 * A vitrine já o exclui.
 */
export async function planosContrataveis() {
  const { planosAutoContrataveis } = await import("./plan-showcase");
  return planosAutoContrataveis();
}
