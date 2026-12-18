import "server-only";
import { timingSafeEqual } from "node:crypto";
import { logger } from "@/lib/logger";
import type {
  BillingProvider,
  ChargeInvoiceInput,
  ChargeInvoiceResult,
  AssinaturaNoGateway,
  CreateSubscriptionInput,
  CreateSubscriptionResult,
  SubStatus,
} from "../billing-provider";
import {
  MIN_CHARGE_CENTS,
  invoiceExternalReference,
} from "../invoice-charge-ref";

/**
 * Adapter Asaas (gateway BR: assinatura recorrente com PIX/boleto/cartão).
 * API REST v3, auth pelo header `access_token`. Sandbox vs produção por env.
 *
 * Docs: https://docs.asaas.com/
 */

// A chave do Asaas contém `$` (`$aact_prod_...`), que o pipeline de env da
// Vercel esvazia. Fallback: `ASAAS_API_KEY_B64` (base64, sem `$`) é decodificada
// aqui. Preferimos a chave direta se ela vier preenchida.
function resolveApiKey(): string | undefined {
  const direct = process.env.ASAAS_API_KEY;
  if (direct) return direct;
  const b64 = process.env.ASAAS_API_KEY_B64;
  if (b64) return Buffer.from(b64, "base64").toString("utf8");
  return undefined;
}

const API_KEY = resolveApiKey();
const ENV = process.env.ASAAS_ENV === "production" ? "production" : "sandbox";
// Atenção ao host de sandbox: é `api-sandbox.asaas.com/v3`, e não
// `sandbox.asaas.com/api/v3`. Este segundo é o domínio de LOGIN da conta de
// sandbox — ele responde, por ser do Asaas, mas devolve "A chave de API
// fornecida é inválida" para qualquer chave, o que manda quem está depurando
// atrás da chave errada. Custou uma rodada inteira de teste.
const BASE =
  ENV === "production"
    ? "https://api.asaas.com/v3"
    : "https://api-sandbox.asaas.com/v3";

async function asaas<T>(
  path: string,
  method: string,
  body?: unknown,
  timeoutMs = 15_000,
): Promise<
  { ok: true; data: T } | { ok: false; status: number; error: string }
> {
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        access_token: API_KEY ?? "",
        "Content-Type": "application/json",
        "User-Agent": "ENDURANCE",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (!res.ok) {
      const detail =
        (Array.isArray(json.errors) &&
          (json.errors[0] as { description?: string })?.description) ||
        `asaas_${res.status}`;
      return { ok: false, status: res.status, error: String(detail) };
    }
    return { ok: true, data: json as T };
  } catch (e) {
    logger.exception("Asaas — falha de rede/timeout", e);
    return { ok: false, status: 0, error: "network" };
  }
}

interface AsaasCustomer {
  id: string;
}
interface AsaasSubscription {
  id: string;
  customer?: string;
  value?: number;
  billingType?: string;
  nextDueDate?: string;
  deleted?: boolean;
  creditCard?: {
    creditCardNumber?: string;
    creditCardBrand?: string;
    creditCardToken?: string;
  };
}
interface AsaasPaymentsList {
  data?: Array<{ invoiceUrl?: string }>;
}
interface AsaasPayment {
  id: string;
  status?: string;
  invoiceUrl?: string;
  deleted?: boolean;
}
interface AsaasPaymentSearch {
  data?: AsaasPayment[];
}

/** yyyy-mm-dd de uma data — formato que o Asaas espera. */
function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** yyyy-mm-dd de hoje mais `dias` — formato que o Asaas espera em datas. */
function dueDateISO(dias = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return d.toISOString().slice(0, 10);
}

export const asaasProvider: BillingProvider = {
  id: "asaas",
  external: true,

  async createSubscription(
    input: CreateSubscriptionInput,
  ): Promise<CreateSubscriptionResult> {
    if (!API_KEY) return { ok: false, error: "ASAAS_API_KEY ausente." };

    // 1. Cliente (externalReference = orgId, p/ o webhook resolver depois).
    // Reaproveita o que já existe: antes, cada tentativa criava outro cliente
    // da mesma empresa no gateway.
    const jaTem = await asaas<{ data?: (AsaasCustomer & { deleted?: boolean })[] }>(
      `/customers?externalReference=${encodeURIComponent(input.orgId)}`,
      "GET",
    );
    const existente = jaTem.ok ? jaTem.data.data?.find((c) => !c.deleted) : undefined;
    const cust = existente
      ? ({ ok: true, data: existente } as const)
      : await asaas<AsaasCustomer>("/customers", "POST", {
          name: input.customer.name,
          email: input.customer.email,
          cpfCnpj: input.customer.cpfCnpj || undefined,
          externalReference: input.orgId,
        });
    if (!cust.ok) return { ok: false, error: cust.error, incerto: cust.status === 0 || cust.status >= 500 };

    // 2. Assinatura mensal.
    //
    // `nextDueDate` é o que faz o teste ser gratuito de verdade: com
    // trialDays = 7, o primeiro vencimento cai daqui a uma semana e o Asaas
    // não cobra nada antes disso. Antes esta data era HOJE — a cobrança saía
    // no ato, e "teste grátis" virava estorno.
    const trialDays = Math.max(0, input.trialDays ?? 0);
    const vencimento = dueDateISO(trialDays);

    // Com cartão o meio é fixo: é ele que permite cobrar sozinho no fim do
    // teste, sem o cliente precisar voltar para pagar.
    //
    // O cartão vai NESTE pedido, e não numa tokenização à parte, por dois
    // motivos. Primeiro, é aqui que o Asaas valida o cartão: se for recusado,
    // a assinatura não é criada e não sobra estado para limpar. Segundo, o
    // endpoint /creditCard/tokenize precisa ser habilitado pelo gerente de
    // contas em produção, sujeito a análise — depender dele faria o cadastro
    // funcionar em sandbox e falhar no ar.
    const card = input.card;
    const comCartao = Boolean(card || input.cardToken);

    const sub = await asaas<AsaasSubscription>("/subscriptions", "POST", {
      customer: cust.data.id,
      billingType: comCartao ? "CREDIT_CARD" : (input.method ?? "UNDEFINED"),
      ...(card
        ? {
            creditCard: {
              holderName: card.holderName,
              number: card.number,
              expiryMonth: card.expiryMonth,
              expiryYear: card.expiryYear,
              ccv: card.ccv,
            },
            creditCardHolderInfo: {
              name: card.holderName,
              email: card.holderEmail,
              cpfCnpj: card.holderCpfCnpj,
              postalCode: card.holderPostalCode,
              addressNumber: card.holderAddressNumber,
              phone: card.holderPhone,
            },
            // O Asaas exige o IP de quem está comprando, não o do servidor.
            remoteIp: card.remoteIp,
          }
        : input.cardToken
          ? { creditCardToken: input.cardToken }
          : {}),
      value: input.valueMonthly,
      cycle: "MONTHLY",
      nextDueDate: vencimento,
      description: `ENDURANCE — plano ${input.planId}`,
      externalReference: input.orgId,
    }, 30_000); // com cartão, a bandeira responde dentro deste pedido
    if (!sub.ok)
      return {
        ok: false,
        error: sub.error,
        // Rede, tempo esgotado ou 5xx: o Asaas pode ter criado mesmo assim.
        incerto: sub.status === 0 || sub.status >= 500,
        // 400 com cartão em mãos é recusa ou dado inválido — coisa que o
        // cliente conserta na tela. 5xx é problema do gateway, que ele não
        // conserta tentando de novo no mesmo segundo.
        declined: comCartao && sub.status >= 400 && sub.status < 500,
      };

    // 3. Link de pagamento da 1ª cobrança (checkout hospedado). O Asaas
    // materializa o payment de forma assíncrona logo após criar a assinatura —
    // sem retry, o GET imediato costuma voltar vazio (race observada em teste).
    let invoiceUrl: string | undefined;
    for (let attempt = 1; attempt <= 3 && !comCartao; attempt++) {
      const pays = await asaas<AsaasPaymentsList>(
        `/subscriptions/${sub.data.id}/payments`,
        "GET",
      );
      invoiceUrl = pays.ok ? pays.data.data?.[0]?.invoiceUrl : undefined;
      if (invoiceUrl) break;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
    if (!invoiceUrl && !comCartao)
      logger.warn("Asaas: assinatura criada mas 1ª cobrança sem invoiceUrl", {
        subscriptionId: sub.data.id,
      });

    return {
      ok: true,
      subscriptionId: sub.data.id,
      customerId: cust.data.id,
      invoiceUrl,
      firstChargeAt: new Date(`${vencimento}T12:00:00`),
      cardBrand: sub.data.creditCard?.creditCardBrand ?? "",
      // O Asaas devolve o número já mascarado; guardamos só o fim.
      cardLast4: (sub.data.creditCard?.creditCardNumber ?? "").slice(-4),
      cardToken: sub.data.creditCard?.creditCardToken,
    };
  },

  async listarAssinaturasAtivas(orgId: string) {
    if (!API_KEY) return { ok: false as const, error: "ASAAS_API_KEY ausente." };
    const r = await asaas<{ data?: AsaasSubscription[] }>(
      `/subscriptions?externalReference=${encodeURIComponent(orgId)}&status=ACTIVE&limit=100`,
      "GET",
    );
    if (!r.ok) return { ok: false as const, error: r.error };
    const vivas = (r.data.data ?? []).filter((s) => !s.deleted);
    // Primeira cobrança em aberto de cada uma (normalmente há uma só assinatura).
    const primeira = await Promise.all(
      vivas.map(async (s) => {
        const p = await asaas<{ data?: { dueDate?: string; status?: string; deleted?: boolean }[] }>(
          `/subscriptions/${s.id}/payments`,
          "GET",
        );
        const abertas = (p.ok ? (p.data.data ?? []) : [])
          .filter((x) => !x.deleted && (x.status === "PENDING" || x.status === "OVERDUE"))
          .map((x) => x.dueDate ?? "")
          .sort();
        return abertas[0] ?? "";
      }),
    );
    const lista: AssinaturaNoGateway[] = vivas
      .map((s, k) => ({
        id: s.id,
        customerId: s.customer ?? "",
        valueCents: Math.round((s.value ?? 0) * 100),
        billingType: s.billingType ?? "",
        nextDueDate: primeira[k],
        cardBrand: s.creditCard?.creditCardBrand ?? "",
        cardLast4: (s.creditCard?.creditCardNumber ?? "").slice(-4),
      }));
    return { ok: true as const, lista };
  },

  async cancelSubscription(
    subscriptionId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    if (!API_KEY) return { ok: false, error: "ASAAS_API_KEY ausente." };
    const r = await asaas(`/subscriptions/${subscriptionId}`, "DELETE");
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  },

  async chargeInvoice(input: ChargeInvoiceInput): Promise<ChargeInvoiceResult> {
    if (!API_KEY) return { ok: false, error: "ASAAS_API_KEY ausente." };
    if (!Number.isInteger(input.valueCents) || input.valueCents <= 0)
      return { ok: false, error: "Valor de cobrança inválido." };
    // Barrado aqui para não gastar uma chamada que o Asaas recusaria.
    if (input.valueCents < MIN_CHARGE_CENTS)
      return {
        ok: false,
        belowMinimum: true,
        error: "Valor abaixo do mínimo de cobrança do gateway.",
      };

    const ref = invoiceExternalReference(input.invoiceId);

    // 1. A cobrança desta fatura já existe? Cobre o processo que morreu entre
    // o Asaas aceitar e o id ser gravado na fatura. Medido no sandbox: a busca
    // por externalReference devolve a cobrança e omite as apagadas.
    const busca = await asaas<AsaasPaymentSearch>(
      `/payments?externalReference=${encodeURIComponent(ref)}`,
      "GET",
    );
    // Sem a busca não dá para afirmar que a cobrança não existe — criar às
    // cegas é o caminho do cliente cobrado duas vezes. Falha e tenta de novo
    // na próxima execução.
    if (!busca.ok)
      return {
        ok: false,
        error: `Não foi possível conferir cobrança existente: ${busca.error}`,
      };
    const existente = (busca.data.data ?? []).find((p) => !p.deleted);
    if (existente)
      return {
        ok: true,
        chargeId: existente.id,
        invoiceUrl: existente.invoiceUrl,
        alreadyExisted: true,
      };

    // 2. Cria. `UNDEFINED` = o cliente escolhe Pix, boleto ou cartão no link,
    // e o Asaas envia o aviso. Não há débito automático no cartão porque o
    // token do cartão não é guardado hoje (ver D51).
    const criada = await asaas<AsaasPayment>("/payments", "POST", {
      customer: input.customerId,
      billingType: "UNDEFINED",
      value: input.valueCents / 100,
      dueDate: isoDate(input.dueDate),
      description: input.description,
      externalReference: ref,
    });
    if (!criada.ok)
      return {
        ok: false,
        // O Asaas tem mínimo próprio; se ele mudar, a recusa chega aqui como
        // 400 e é tratada como valor baixo, não como falha do sistema.
        belowMinimum:
          criada.status === 400 && /m[ií]nimo/i.test(criada.error),
        error: criada.error,
      };

    return {
      ok: true,
      chargeId: criada.data.id,
      invoiceUrl: criada.data.invoiceUrl,
    };
  },
};

/**
 * Verifica o token do webhook Asaas (header `asaas-access-token`) contra
 * ASAAS_WEBHOOK_TOKEN, em tempo constante. Sem o token configurado, retorna
 * `verified:false` (processa em sandbox/dev mas registra que não verificou).
 */
export function verifyAsaasWebhook(headerToken: string | null): {
  ok: boolean;
  verified: boolean;
} {
  const expected = process.env.ASAAS_WEBHOOK_TOKEN;
  if (!expected) {
    // Segredo ausente bloqueia em produção. Este token ESTÁ configurado hoje,
    // mas liberar sem ele deixava a porta aberta para o dia em que alguém
    // removesse a variável — e o webhook de cobrança ativa assinatura.
    if (process.env.NODE_ENV === "production") {
      logger.error(
        "Webhook Asaas sem ASAAS_WEBHOOK_TOKEN definido — bloqueando",
      );
      return { ok: false, verified: false };
    }
    logger.warn("Webhook Asaas sem ASAAS_WEBHOOK_TOKEN — liberando em dev");
    return { ok: true, verified: false };
  }
  if (!headerToken) return { ok: false, verified: false };
  const a = Buffer.from(headerToken);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return { ok: false, verified: false };
  return { ok: timingSafeEqual(a, b), verified: true };
}

/**
 * Mapeia o evento de webhook do Asaas → novo status da assinatura interna.
 * `null` = evento irrelevante (sem mudança de status).
 */
export function mapAsaasEvent(event: string): SubStatus | null {
  switch (event) {
    case "PAYMENT_CONFIRMED":
    case "PAYMENT_RECEIVED":
      return "active";
    case "PAYMENT_OVERDUE":
    case "PAYMENT_REFUNDED":
    case "PAYMENT_CHARGEBACK_REQUESTED":
    case "PAYMENT_CHARGEBACK_DISPUTE":
      return "past_due";
    case "SUBSCRIPTION_DELETED":
      return "canceled";
    default:
      return null;
  }
}
