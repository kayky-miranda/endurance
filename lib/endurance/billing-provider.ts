import "server-only";

/**
 * Abstração de provedor de cobrança recorrente (mesmo padrão de
 * fiscal-provider / pix-provider). Com ASAAS_API_KEY definido, usa o Asaas;
 * senão, o provedor "manual" (auto-gerido, comportamento atual do protótipo).
 *
 * Trocar de gateway = implementar BillingProvider noutro adapter.
 */

// Definição única em billing.ts (que não é server-only e serve também ao
// cliente). Reexportado aqui só para os adapters não precisarem saber disso.
export type { SubStatus } from "./billing";

export interface SubscriptionCustomer {
  name: string;
  email: string;
  cpfCnpj?: string;
}

export interface CreateSubscriptionInput {
  /** Vira o externalReference no gateway → o webhook resolve a org por ele. */
  orgId: string;
  planId: string;
  valueMonthly: number;
  customer: SubscriptionCustomer;
  method?: "PIX" | "BOLETO" | "CREDIT_CARD" | "UNDEFINED";
  /**
   * Dias até a PRIMEIRA cobrança. Com 7, o gateway agenda o primeiro
   * vencimento para daqui a uma semana e nada é cobrado antes disso — é o que
   * torna o teste gratuito de verdade, e não um estorno depois.
   *
   * Ausente ou 0 = cobra hoje (comportamento anterior, mantido para troca de
   * plano de quem já é cliente pagante).
   */
  trialDays?: number;
  /**
   * Cartão do cliente. Vai no MESMO pedido que cria a assinatura, porque é
   * esse pedido que o gateway usa para validar o cartão — se o cartão for
   * recusado, a assinatura não nasce, e não existe estado intermediário para
   * limpar depois.
   *
   * Não é persistido em lugar nenhum: sai da tela, atravessa este processo e
   * fica no gateway. O que volta e é guardado são bandeira, últimos quatro
   * dígitos e o token.
   */
  card?: CardInput;
  /** Cartão já tokenizado numa contratação anterior, no lugar de `card`. */
  cardToken?: string;
}

export interface CreateSubscriptionResult {
  ok: boolean;
  subscriptionId?: string;
  customerId?: string;
  /** Link de pagamento da primeira cobrança (checkout hospedado do gateway). */
  invoiceUrl?: string;
  /** Data agendada da primeira cobrança, como o gateway a registrou. */
  firstChargeAt?: Date;
  /** Bandeira e fim do cartão aceito, devolvidos pelo gateway. Só exibição. */
  cardBrand?: string;
  cardLast4?: string;
  /** Token para cobranças futuras, quando o gateway o devolve. */
  cardToken?: string;
  /**
   * Mensagem do gateway sobre a recusa, já pronta para mostrar ao cliente.
   * Existe separada de `error` porque recusa de cartão não é falha do sistema:
   * é resposta esperada, e o cliente corrige e tenta de novo.
   */
  declined?: boolean;
  error?: string;
}

/** Dados mínimos do cartão para tokenizar. NUNCA persistidos. */
export interface CardInput {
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
  remoteIp: string;
}


export interface BillingProvider {
  id: string;
  /** true quando é um gateway real (não o stub manual). */
  external: boolean;
  createSubscription(
    input: CreateSubscriptionInput,
  ): Promise<CreateSubscriptionResult>;
  cancelSubscription(
    subscriptionId: string,
  ): Promise<{ ok: boolean; error?: string }>;
}

import { asaasProvider } from "./billing-providers/asaas";
import { manualProvider } from "./billing-providers/manual";

/** Escolhe o provedor conforme as envs disponíveis. */
export function resolveBillingProvider(): BillingProvider {
  // ASAAS_API_KEY tem `$` e a Vercel a esvazia; ASAAS_API_KEY_B64 (base64) é o
  // fallback à prova de `$`. Qualquer um dos dois habilita o gateway Asaas.
  const hasAsaas = Boolean(
    process.env.ASAAS_API_KEY || process.env.ASAAS_API_KEY_B64,
  );
  return hasAsaas ? asaasProvider : manualProvider;
}
