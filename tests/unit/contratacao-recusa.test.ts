import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * O caminho de RECUSA do cartão, que o sandbox do Asaas não consegue exercitar.
 *
 * Os cartões de recusa publicados pelo Asaas são aceitos pelo endpoint de
 * assinatura em sandbox — verificado com vencimento hoje e em D+7, os dois
 * aprovaram. Então a recusa de verdade só aparece em produção, e é tarde
 * demais para descobrir ali se tratamos bem.
 *
 * O que importa, de todo modo, é o NOSSO comportamento diante de uma recusa:
 * nada gravado, cadastro intacto e retomável. Isso dá para fixar aqui, de
 * forma determinística e para sempre, mandando o provedor recusar.
 */

const { prisma, provider } = vi.hoisted(() => ({
  prisma: {
    organization: { findUnique: vi.fn() },
    subscription: { findUnique: vi.fn(), update: vi.fn() },
    fiscalConfig: { findUnique: vi.fn() },
    // A contratação passa pela vitrine (`planosPublicados`). Banco sem
    // catálogo = recuo ao catálogo TypeScript, que é o caminho que estes
    // testes exercitam: eles contratam "professional".
    plan: { findMany: vi.fn().mockResolvedValue([]) },
  },
  provider: {
    id: "asaas",
    external: true,
    createSubscription: vi.fn(),
    cancelSubscription: vi.fn(),
    listarAssinaturasAtivas: vi.fn().mockResolvedValue({ ok: true, lista: [] }),
  },
}));

vi.mock("@/lib/db", () => ({ prisma }));
// A trava de uma tentativa por vez é coberta em contratacao-idempotente.
vi.mock("@/lib/rate-limit", () => ({ hit: vi.fn(async () => ({ ok: true, retryAfterSec: 0 })) }));
vi.mock("@/lib/endurance/billing-provider", () => ({
  resolveBillingProvider: () => provider,
}));

import { contratarComCartao } from "@/lib/endurance/trial-cartao";

const ORG = "org1";
const CARTAO = {
  holderName: "FULANA DE TAL",
  number: "5184019740373151",
  expiryMonth: "12",
  expiryYear: "2030",
  ccv: "123",
  holderEmail: "fulana@exemplo.invalid",
  holderCpfCnpj: "11144477735",
  holderPostalCode: "13010001",
  holderAddressNumber: "100",
  holderPhone: "1933334444",
  remoteIp: "127.0.0.1",
};

/** Conta parada na etapa de pagamento: plano escolhido, sem cartão. */
function contaAguardandoPagamento(extra: Record<string, unknown> = {}) {
  return {
    id: "sub1",
    status: "incomplete",
    pendingPlan: "professional",
    paymentMethodAt: null,
    billingDocument: "11144477735",
    asaasSubscriptionId: null,
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.organization.findUnique.mockResolvedValue({
    name: "Empresa",
    slug: "empresa",
  });
  prisma.fiscalConfig.findUnique.mockResolvedValue(null);
  prisma.subscription.findUnique.mockResolvedValue(contaAguardandoPagamento());
});

describe("contratarComCartao — cartão recusado", () => {
  it("não grava nada e devolve `recusado` para a tela poder orientar", async () => {
    provider.createSubscription.mockResolvedValue({
      ok: false,
      declined: true,
      error: "Transação não autorizada pelo emissor do cartão.",
    });

    const r = await contratarComCartao(ORG, CARTAO, "fulana@exemplo.invalid");

    expect(r.ok).toBe(false);
    expect(r.recusado).toBe(true);
    expect(r.error).toContain("não autorizada");
    // O ponto central: a recusa não pode deixar rastro no banco, senão o
    // cliente fica num meio-termo em que não entrou nem pode tentar de novo.
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it("falha de sistema não é marcada como recusa", async () => {
    provider.createSubscription.mockResolvedValue({
      ok: false,
      error: "gateway fora do ar",
    });

    const r = await contratarComCartao(ORG, CARTAO, "fulana@exemplo.invalid");

    expect(r.ok).toBe(false);
    // Sem `recusado`, a tela não manda o cliente conferir o cartão — o
    // problema não é dele, e mandar trocar de cartão seria mentira.
    expect(r.recusado).toBeFalsy();
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it("depois da recusa, a tentativa seguinte passa e conclui o cadastro", async () => {
    provider.createSubscription
      .mockResolvedValueOnce({ ok: false, declined: true, error: "recusado" })
      .mockResolvedValueOnce({
        ok: true,
        subscriptionId: "sub_ok",
        customerId: "cus_ok",
        firstChargeAt: new Date("2026-11-21T12:00:00Z"),
        cardBrand: "VISA",
        cardLast4: "2220",
      });

    const primeira = await contratarComCartao(ORG, CARTAO, "f@exemplo.invalid");
    expect(primeira.ok).toBe(false);

    const segunda = await contratarComCartao(ORG, CARTAO, "f@exemplo.invalid");
    expect(segunda.ok).toBe(true);

    const gravado = prisma.subscription.update.mock.calls[0][0].data;
    expect(gravado.status).toBe("trialing");
    expect(gravado.plan).toBe("professional");
    expect(gravado.cardLast4).toBe("2220");
    // pendingPlan zerado: é ele que faz a máquina de etapas dizer "falta
    // pagar". Deixá-lo preencheria o portão para sempre.
    expect(gravado.pendingPlan).toBeNull();
    expect(gravado.paymentMethodAt).toBeInstanceOf(Date);
  });

  it("tentativa anterior que criou assinatura no gateway é cancelada antes da nova", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      contaAguardandoPagamento({ asaasSubscriptionId: "sub_orfa" }),
    );
    provider.cancelSubscription.mockResolvedValue({ ok: true });
    provider.createSubscription.mockResolvedValue({
      ok: true,
      subscriptionId: "sub_novo",
      customerId: "cus",
      cardBrand: "VISA",
      cardLast4: "2220",
    });

    await contratarComCartao(ORG, CARTAO, "f@exemplo.invalid");

    // Sem isto sobraria uma assinatura órfã cobrando o cliente todo mês.
    expect(provider.cancelSubscription).toHaveBeenCalledWith("sub_orfa");
  });

  it("conta que já contratou não contrata de novo", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      contaAguardandoPagamento({ paymentMethodAt: new Date() }),
    );

    const r = await contratarComCartao(ORG, CARTAO, "f@exemplo.invalid");

    expect(r.ok).toBe(false);
    expect(provider.createSubscription).not.toHaveBeenCalled();
  });

  it("sem plano escolhido, o cartão nem chega ao gateway", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      contaAguardandoPagamento({ pendingPlan: null }),
    );

    const r = await contratarComCartao(ORG, CARTAO, "f@exemplo.invalid");

    expect(r.ok).toBe(false);
    expect(r.error).toContain("plano");
    expect(provider.createSubscription).not.toHaveBeenCalled();
  });
});
