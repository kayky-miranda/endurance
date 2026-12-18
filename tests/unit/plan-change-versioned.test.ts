import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Troca de plano e promoção de contrato sobre o catálogo do banco.
 *
 * O requisito central: **o cliente é promovido para a versão que aceitou**.
 * Entre abrir o checkout e o gateway confirmar o pagamento podem passar
 * minutos ou dias, e nesse intervalo um administrador pode cadastrar um
 * reajuste. Resolver a versão na confirmação cobraria um preço que o cliente
 * nunca viu — por isso a versão é capturada no checkout
 * (`pendingPlanVersionId`).
 */

const { prisma, provider, termosParaContratarComRecuo, termosDaVersao } =
  vi.hoisted(() => ({
    prisma: {
      subscription: {
        findUnique: vi.fn(),
        upsert: vi.fn(),
        updateMany: vi.fn(),
        update: vi.fn(),
      },
      organization: { findUnique: vi.fn() },
      fiscalConfig: { findUnique: vi.fn() },
      invoice: {
        findMany: vi.fn(),
        create: vi.fn(),
        count: vi.fn(),
        findFirst: vi.fn(),
      },
    },
    provider: {
      id: "asaas",
      external: true,
      createSubscription: vi.fn(),
      cancelSubscription: vi.fn(),
    listarAssinaturasAtivas: vi.fn().mockResolvedValue({ ok: true, lista: [] }),
    },
    termosParaContratarComRecuo: vi.fn(),
    termosDaVersao: vi.fn(),
  }));

vi.mock("@/lib/db", () => ({ prisma }));
vi.mock("@/lib/endurance/billing-provider", () => ({
  resolveBillingProvider: () => provider,
}));
vi.mock("@/lib/endurance/plan-contract", () => ({
  termosParaContratarComRecuo,
}));
vi.mock("@/lib/endurance/plan-store", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, termosDaVersao };
});

import {
  createExternalSubscription,
  applyGatewayEvent,
} from "@/lib/endurance/billing-service";

const ORG = "org_1";

function termos(over: Record<string, unknown> = {}) {
  return {
    planId: "flex",
    planName: "Flex",
    planVersionId: "pv_flex_1",
    versao: 1,
    origem: "banco",
    condicoes: {
      estrategia: "HYBRID",
      mensalidadeCents: 14_990,
      percentualBps: 50,
      tetoCents: 59_990,
    },
    entitlements: {
      seats: 3,
      extraSeatCents: 3_990,
      aiCredits: 150,
      fiscalDocs: 200,
      fiscalOverageCents: 25,
      adds: [],
    },
    ...over,
  };
}

const contrato = (t = termos(), recorrenteCents = 14_990) => ({
  termos: t,
  recorrenteCents,
  temParteVariavel: t.condicoes.percentualBps > 0,
});

beforeEach(() => {
  vi.clearAllMocks();
  termosParaContratarComRecuo.mockResolvedValue(contrato());
  provider.createSubscription.mockResolvedValue({
    ok: true,
    subscriptionId: "sub_asaas_1",
    customerId: "cus_1",
    invoiceUrl: "https://asaas/checkout",
  });
  prisma.organization.findUnique.mockResolvedValue({ name: "Mercado" });
  prisma.fiscalConfig.findUnique.mockResolvedValue({ cnpj: "11222333000181" });
  prisma.subscription.findUnique.mockResolvedValue({
    id: "sub_1",
    billingDocument: "11222333000181",
    asaasSubscriptionId: null,
  });
  prisma.subscription.upsert.mockResolvedValue({ id: "sub_1" });
  prisma.subscription.updateMany.mockResolvedValue({ count: 1 });
  // `emitirFatura` é função local de billing-service; a fatura é observada
  // onde ela de fato acontece.
  prisma.invoice.count.mockResolvedValue(0);
  prisma.invoice.findMany.mockResolvedValue([]);
  prisma.invoice.create.mockResolvedValue({ id: "inv_1" });
  prisma.invoice.findFirst.mockResolvedValue(null);
});

/** Dados do `invoice.create` da última emissão. */
const faturaEmitida = () =>
  prisma.invoice.create.mock.calls.at(-1)?.[0]?.data;

describe("createExternalSubscription", () => {
  it("aceita um plano do banco, que o catálogo TypeScript não conhece", async () => {
    const r = await createExternalSubscription(ORG, "flex", "a@b.com");
    expect(r.ok).toBe(true);
  });

  it("captura a versão no CHECKOUT", async () => {
    await createExternalSubscription(ORG, "flex", "a@b.com");
    const up = prisma.subscription.upsert.mock.calls[0][0];
    expect(up.update.pendingPlanVersionId).toBe("pv_flex_1");
    expect(up.create.pendingPlanVersionId).toBe("pv_flex_1");
  });

  it("manda ao gateway só a parte FIXA do híbrido", async () => {
    await createExternalSubscription(ORG, "flex", "a@b.com");
    expect(provider.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "flex", valueMonthly: 149.9 }),
    );
  });

  it("recusa plano que não está à venda, sem chamar o gateway", async () => {
    termosParaContratarComRecuo.mockResolvedValue(null);
    const r = await createExternalSubscription(ORG, "fantasma", "a@b.com");
    expect(r).toEqual({ ok: false, error: "Plano inválido." });
    expect(provider.createSubscription).not.toHaveBeenCalled();
  });

  it("recusa plano sem cobrança recorrente", async () => {
    termosParaContratarComRecuo.mockResolvedValue(contrato(termos(), 0));
    const r = await createExternalSubscription(ORG, "flex", "a@b.com");
    expect(r).toEqual({ ok: false, error: "Este plano não é cobrado." });
  });
});

describe("applyGatewayEvent — promoção", () => {
  function assinaturaPendente(over: Record<string, unknown> = {}) {
    prisma.subscription.findUnique.mockResolvedValue({
      id: "sub_1",
      organizationId: ORG,
      plan: "starter",
      pendingPlan: "flex",
      pendingPlanVersionId: "pv_flex_1",
      ...over,
    });
  }

  it("promove para a versão CAPTURADA, não para a vigente de agora", async () => {
    // Um reajuste entrou em vigor entre o checkout e a confirmação. O cliente
    // tem de ficar com o que aceitou.
    assinaturaPendente();
    termosDaVersao.mockResolvedValue(termos());
    termosParaContratarComRecuo.mockResolvedValue(
      contrato(termos({ planVersionId: "pv_flex_2", versao: 2 }), 16_990),
    );

    const r = await applyGatewayEvent(ORG, "active");

    expect(termosDaVersao).toHaveBeenCalledWith("pv_flex_1");
    const data = prisma.subscription.updateMany.mock.calls[0][0].data;
    expect(data.planVersionId).toBe("pv_flex_1");
    expect(r.activatedPlan).toBe("flex");
  });

  it("amarra a assinatura à versão e limpa a pendência", async () => {
    assinaturaPendente();
    termosDaVersao.mockResolvedValue(termos());
    const data = (await applyGatewayEvent(ORG, "active"),
      prisma.subscription.updateMany.mock.calls[0][0].data);
    expect(data.plan).toBe("flex");
    expect(data.planVersionId).toBe("pv_flex_1");
    expect(data.pendingPlan).toBeNull();
    expect(data.pendingPlanVersionId).toBeNull();
    expect(data.seats).toBe(3);
  });

  it("contrato antigo sem versão capturada cai na vigente — comportamento de antes", async () => {
    assinaturaPendente({ pendingPlanVersionId: null });
    termosParaContratarComRecuo.mockResolvedValue(contrato());
    await applyGatewayEvent(ORG, "active");
    expect(termosDaVersao).not.toHaveBeenCalled();
    expect(
      prisma.subscription.updateMany.mock.calls[0][0].data.planVersionId,
    ).toBe("pv_flex_1");
  });

  it("versão capturada que sumiu do banco recua para a vigente em vez de travar", async () => {
    assinaturaPendente();
    termosDaVersao.mockResolvedValue(null);
    termosParaContratarComRecuo.mockResolvedValue(contrato());
    const r = await applyGatewayEvent(ORG, "active");
    expect(r.activatedPlan).toBe("flex");
  });

  it("a fatura de ativação cobra só a mensalidade, não o percentual", async () => {
    // O percentual é sobre o faturamento do CICLO, que ainda não aconteceu.
    assinaturaPendente();
    termosDaVersao.mockResolvedValue(termos());
    await applyGatewayEvent(ORG, "active");
    expect(faturaEmitida()).toMatchObject({ plan: "flex", amount: 149.9 });
  });

  it("USAGE_BASED não emite fatura de mensalidade na ativação", async () => {
    assinaturaPendente();
    termosDaVersao.mockResolvedValue(
      termos({
        condicoes: {
          estrategia: "USAGE_BASED",
          mensalidadeCents: 0,
          percentualBps: 150,
          tetoCents: 0,
        },
      }),
    );
    await applyGatewayEvent(ORG, "active");
    expect(faturaEmitida()).toMatchObject({ amount: 0 });
  });

  it("0 assentos vira ilimitado na assinatura, não zero", async () => {
    assinaturaPendente();
    termosDaVersao.mockResolvedValue(
      termos({ entitlements: { ...termos().entitlements, seats: 0 } }),
    );
    await applyGatewayEvent(ORG, "active");
    expect(prisma.subscription.updateMany.mock.calls[0][0].data.seats).toBe(
      9999,
    );
  });

  it("webhook reentregue não promove de novo", async () => {
    assinaturaPendente();
    termosDaVersao.mockResolvedValue(termos());
    prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
    const r = await applyGatewayEvent(ORG, "active");
    expect(prisma.invoice.create).not.toHaveBeenCalled();
    expect(r.activatedPlan).toBeNull();
  });
});
