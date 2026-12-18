import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Cobrança em dobro no cadastro do cartão.
 *
 * Antes: a resposta do gateway se perdia (tempo esgotado), o cliente via
 * "network", tentava de novo e uma SEGUNDA assinatura era criada — a primeira
 * já existia lá, com o cartão aceito. As duas cobrariam no dia 7.
 *
 * Agora a contratação confere o gateway antes de criar e depois de uma
 * resposta perdida, e reaproveita o que já existe.
 */

const { prisma, provider, rate } = vi.hoisted(() => ({
  prisma: {
    organization: { findUnique: vi.fn() },
    subscription: { findUnique: vi.fn(), update: vi.fn() },
    fiscalConfig: { findUnique: vi.fn() },
    plan: { findMany: vi.fn().mockResolvedValue([]) },
  },
  provider: {
    id: "asaas",
    external: true,
    createSubscription: vi.fn(),
    cancelSubscription: vi.fn(),
    listarAssinaturasAtivas: vi.fn(),
  },
  rate: { livre: true },
}));

vi.mock("@/lib/db", () => ({ prisma }));
vi.mock("@/lib/endurance/billing-provider", () => ({ resolveBillingProvider: () => provider }));
vi.mock("@/lib/rate-limit", () => ({ hit: vi.fn(async () => ({ ok: rate.livre, retryAfterSec: 0 })) }));

import { contratarComCartao } from "@/lib/endurance/trial-cartao";
import { planById } from "@/lib/endurance/billing";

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
const VALOR_C = Math.round((planById("professional")?.priceMonthly ?? 0) * 100);
const noGateway = (x: Partial<{ id: string; valueCents: number; billingType: string }> = {}) => ({
  id: "sub_perdida",
  customerId: "cus_1",
  valueCents: VALOR_C,
  billingType: "CREDIT_CARD",
  nextDueDate: "2026-12-24",
  cardBrand: "VISA",
  cardLast4: "3151",
  ...x,
});
const contratar = () => contratarComCartao(ORG, CARTAO, "fulana@exemplo.invalid");

beforeEach(() => {
  vi.clearAllMocks();
  rate.livre = true;
  prisma.organization.findUnique.mockResolvedValue({ name: "Empresa", slug: "empresa" });
  prisma.fiscalConfig.findUnique.mockResolvedValue(null);
  prisma.subscription.findUnique.mockResolvedValue({
    id: "s1",
    status: "incomplete",
    pendingPlan: "professional",
    paymentMethodAt: null,
    billingDocument: "11144477735",
    asaasSubscriptionId: null,
  });
  provider.listarAssinaturasAtivas.mockResolvedValue({ ok: true, lista: [] });
  provider.cancelSubscription.mockResolvedValue({ ok: true });
});

describe("cadastro do cartão sem cobrança em dobro", () => {
  it("assinatura que ficou no gateway é reaproveitada: nada novo é criado", async () => {
    provider.listarAssinaturasAtivas.mockResolvedValue({ ok: true, lista: [noGateway()] });
    const r = await contratar();
    expect(r.ok).toBe(true);
    expect(provider.createSubscription).not.toHaveBeenCalled();
    expect(provider.cancelSubscription).not.toHaveBeenCalled();
    const gravado = prisma.subscription.update.mock.calls[0][0].data;
    expect(gravado.asaasSubscriptionId).toBe("sub_perdida");
    expect(gravado.cardLast4).toBe("3151");
    expect(gravado.paymentMethodAt).toBeInstanceOf(Date);
  });

  it("resposta perdida, mas o gateway criou: conclui com a que existe", async () => {
    provider.createSubscription.mockResolvedValue({ ok: false, error: "network", incerto: true });
    provider.listarAssinaturasAtivas
      .mockResolvedValueOnce({ ok: true, lista: [] })
      .mockResolvedValueOnce({ ok: true, lista: [noGateway({ id: "sub_tardia" })] });
    const r = await contratar();
    expect(r.ok).toBe(true);
    expect(provider.createSubscription).toHaveBeenCalledTimes(1);
    expect(prisma.subscription.update.mock.calls[0][0].data.asaasSubscriptionId).toBe("sub_tardia");
  });

  it("resposta perdida e nada no gateway: mensagem clara, nada gravado", async () => {
    provider.createSubscription.mockResolvedValue({ ok: false, error: "network", incerto: true });
    const r = await contratar();
    expect(r.ok).toBe(false);
    expect(r.error).not.toBe("network");
    expect(r.error).toMatch(/não respondeu a tempo/);
    expect(r.recusado).toBeFalsy();
    expect(prisma.subscription.update).not.toHaveBeenCalled();
    expect(provider.listarAssinaturasAtivas).toHaveBeenCalledTimes(4); // antes + 3 conferências
  });

  it("sem conseguir conferir o gateway, não cria às cegas", async () => {
    provider.listarAssinaturasAtivas.mockResolvedValue({ ok: false, error: "network" });
    const r = await contratar();
    expect(r.ok).toBe(false);
    expect(provider.createSubscription).not.toHaveBeenCalled();
  });

  it("assinatura de outro valor no gateway é cancelada e a certa é criada", async () => {
    provider.listarAssinaturasAtivas.mockResolvedValue({ ok: true, lista: [noGateway({ id: "sub_outro", valueCents: 4990 })] });
    provider.createSubscription.mockResolvedValue({ ok: true, subscriptionId: "sub_nova", customerId: "cus_1" });
    const r = await contratar();
    expect(r.ok).toBe(true);
    expect(provider.cancelSubscription).toHaveBeenCalledWith("sub_outro");
    expect(prisma.subscription.update.mock.calls[0][0].data.asaasSubscriptionId).toBe("sub_nova");
  });

  it("duas reaproveitáveis: fica uma, a outra é cancelada", async () => {
    provider.listarAssinaturasAtivas.mockResolvedValue({ ok: true, lista: [noGateway({ id: "a" }), noGateway({ id: "b" })] });
    const r = await contratar();
    expect(r.ok).toBe(true);
    expect(provider.cancelSubscription.mock.calls).toEqual([["b"]]);
    expect(provider.createSubscription).not.toHaveBeenCalled();
  });

  it("outra tentativa em andamento: recusa sem tocar no gateway", async () => {
    rate.livre = false;
    const r = await contratar();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/sendo confirmado/);
    expect(provider.listarAssinaturasAtivas).not.toHaveBeenCalled();
    expect(provider.createSubscription).not.toHaveBeenCalled();
  });

  it("recusa do cartão continua sendo recusa (não é tratada como resposta perdida)", async () => {
    provider.createSubscription.mockResolvedValue({ ok: false, declined: true, error: "Cartão recusado pelo emissor." });
    const r = await contratar();
    expect(r).toMatchObject({ ok: false, recusado: true, error: "Cartão recusado pelo emissor." });
    expect(provider.listarAssinaturasAtivas).toHaveBeenCalledTimes(1);
  });
});
