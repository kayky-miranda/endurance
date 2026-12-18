import "server-only";
import type {
  BillingProvider,
  ChargeInvoiceInput,
  ChargeInvoiceResult,
  CreateSubscriptionInput,
  CreateSubscriptionResult,
} from "../billing-provider";
import { MIN_CHARGE_CENTS } from "../invoice-charge-ref";

/**
 * Provedor "manual" (auto-gerido). Sem gateway externo: a assinatura é tratada
 * internamente (ativação imediata em billing-service.changePlan). Mantido como
 * fallback de dev/protótipo, espelhando o comportamento atual.
 */
export const manualProvider: BillingProvider = {
  id: "manual",
  external: false,

  async createSubscription(
    input: CreateSubscriptionInput,
  ): Promise<CreateSubscriptionResult> {
    // Sem gateway: devolve um id sintético; a ativação real é feita pelo
    // changePlan (auto-gerido). Não há checkout hospedado.
    return {
      ok: true,
      subscriptionId: `manual_${input.orgId}_${input.planId}`,
      customerId: `manual_${input.orgId}`,
    };
  },
  async cancelSubscription(): Promise<{ ok: boolean; error?: string }> {
    return { ok: true };
  },
  async listarAssinaturasAtivas() {
    return { ok: true as const, lista: [] };
  },

  /**
   * Sem gateway, não há dinheiro se movendo: a cobrança é um id sintético e
   * DETERMINÍSTICO pela fatura, o que dá a mesma idempotência do gateway real
   * (chamar duas vezes devolve a mesma cobrança). Aplica o mesmo mínimo do
   * gateway para que um teste contra este stub não aprove um valor que o
   * gateway recusaria.
   *
   * O serviço de cobrança não chama este stub em produção (`external: false`
   * significa "cobrança é manual"); ele existe para o contrato ser testável
   * inteiro sem rede.
   */
  async chargeInvoice(input: ChargeInvoiceInput): Promise<ChargeInvoiceResult> {
    if (!Number.isInteger(input.valueCents) || input.valueCents <= 0)
      return { ok: false, error: "Valor de cobrança inválido." };
    if (input.valueCents < MIN_CHARGE_CENTS)
      return {
        ok: false,
        belowMinimum: true,
        error: "Valor abaixo do mínimo de cobrança.",
      };
    return { ok: true, chargeId: `manual_inv_${input.invoiceId}` };
  },
};
