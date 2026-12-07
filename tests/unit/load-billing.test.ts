import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * `loadBilling` — o que o CLIENTE vê na tela de assinatura.
 *
 * É o critério de aceite 1.7 do plano ("cliente vê fatura com linhas, consumo
 * do ciclo e plano vigente") e não tinha teste nenhum. As três coisas que
 * estes testes guardam já quebraram antes, em produção ou no staging:
 *
 *   - o NOME do plano vindo do banco, não o slug (um cliente já viu "Teste");
 *   - o PREÇO vindo dos TERMOS, a mesma fonte que precifica a fatura, para a
 *     tela não discordar do que foi cobrado;
 *   - o VALOR da fatura batendo com `totalCents`, porque `amount` é um
 *     Decimal derivado e nada no banco força os dois a concordarem.
 */

const { prisma, condicoesDaAssinatura } = vi.hoisted(() => ({
  prisma: {
    subscription: { findUnique: vi.fn() },
    invoice: { findMany: vi.fn() },
    plan: { findMany: vi.fn() },
  },
  condicoesDaAssinatura: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma, prismaAdmin: prisma }));
vi.mock("@/lib/endurance/plan-store", () => ({
  condicoesDaAssinatura,
  termosDaVersao: vi.fn(),
}));

import { loadBilling } from "@/lib/endurance/billing-service";

const FIM = new Date("2027-01-01T00:00:00Z");

function assinatura(over: Record<string, unknown> = {}) {
  return {
    id: "sub1",
    organizationId: "org1",
    plan: "flex",
    planVersionId: "pv1",
    status: "active",
    seats: 3,
    currentPeriodStart: new Date("2026-12-01T00:00:00Z"),
    currentPeriodEnd: FIM,
    cancelAtPeriodEnd: false,
    trialEndsAt: null,
    pendingPlan: null,
    billingDocument: "12345678909",
    paymentMethodAt: new Date("2026-12-01T00:00:00Z"),
    cardBrand: "visa",
    cardLast4: "4242",
    firstChargeAt: null,
    ...over,
  };
}

function fatura(over: Record<string, unknown> = {}) {
  return {
    id: "inv1",
    number: "2026-0001",
    plan: "flex",
    amount: 612.4,
    totalCents: 61_240,
    status: "pendente",
    periodStart: new Date("2026-12-01T00:00:00Z"),
    periodEnd: FIM,
    issuedAt: FIM,
    creditoAplicadoCents: 0,
    vendasElegiveisCents: 10_000_000,
    lines: [
      { kind: "assinatura", descricao: "Assinatura Flex", quantidade: 1, unitarioCents: 14_990, totalCents: 14_990 },
      { kind: "participacao", descricao: "Participação no faturamento (0,5% de R$ 100.000,00)", quantidade: 1, unitarioCents: 50_000, totalCents: 50_000 },
      { kind: "excedente", descricao: "Documentos fiscais acima de 200", quantidade: 50, unitarioCents: 25, totalCents: 1_250 },
    ],
    ...over,
  };
}

const TERMOS_FLEX = {
  planId: "flex",
  planName: "Flex",
  planVersionId: "pv1",
  versao: 1,
  origem: "banco" as const,
  condicoes: { estrategia: "HYBRID" as const, mensalidadeCents: 14_990, percentualBps: 50, tetoCents: 59_990 },
  entitlements: { seats: 3, extraSeatCents: 3_990, aiCredits: 150, fiscalDocs: 200, fiscalOverageCents: 25, adds: [] },
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.subscription.findUnique.mockResolvedValue(assinatura());
  prisma.invoice.findMany.mockResolvedValue([fatura()]);
  prisma.plan.findMany.mockResolvedValue([{ id: "flex", name: "Flex" }]);
  condicoesDaAssinatura.mockResolvedValue(TERMOS_FLEX);
});

describe("o plano que o cliente vê", () => {
  it("nome e preço vêm dos TERMOS, não do catálogo pelo slug", async () => {
    // A tela não pode discordar da fatura: os dois leem a mesma fonte.
    const { billing } = await loadBilling("org1");
    expect(billing.planName).toBe("Flex");
    expect(billing.planPriceCents).toBe(14_990);
  });

  it("plano sem termos resolvíveis cai no rótulo, não em string vazia", async () => {
    // Pior que um nome feio é um cartão de plano sem nome nenhum.
    condicoesDaAssinatura.mockResolvedValue(null);
    const { billing } = await loadBilling("org1");
    expect(billing.planName).toBeTruthy();
    expect(billing.planPriceCents).toBe(0);
  });

  it("sem linha de assinatura devolve o padrão virtual, sem estourar", async () => {
    // A linha de Subscription só é materializada na primeira troca de plano.
    prisma.subscription.findUnique.mockResolvedValue(null);
    const { billing } = await loadBilling("org1");
    expect(billing.virtual).toBe(true);
    expect(condicoesDaAssinatura).not.toHaveBeenCalled();
  });

  it("as faturas não dependem da linha de assinatura existir", async () => {
    // Fatura e assinatura são consultas independentes, e tem de continuar
    // assim: quem já foi cobrado precisa conseguir ver o que pagou mesmo que
    // a linha de assinatura tenha sido removida.
    prisma.subscription.findUnique.mockResolvedValue(null);
    const { invoices } = await loadBilling("org1");
    expect(invoices).toHaveLength(1);
    expect(invoices[0].number).toBe("2026-0001");
  });

  it("não vaza o cartão além de bandeira e quatro dígitos", async () => {
    const { billing } = await loadBilling("org1");
    expect(billing.temCartao).toBe(true);
    expect(billing.cardLast4).toBe("4242");
    expect(JSON.stringify(billing)).not.toContain("paymentMethodAt");
  });
});

describe("as faturas que o cliente vê", () => {
  it("o valor exibido bate com totalCents da fatura", async () => {
    // `amount` é Decimal derivado de `totalCents` no fechamento, e NADA no
    // banco força os dois a concordarem. Se divergirem, o cliente vê um valor
    // e paga outro — e a tela é o lado que ele tem na mão.
    const { invoices } = await loadBilling("org1");
    expect(Math.round(invoices[0].amount * 100)).toBe(61_240);
  });

  it("centavos mandam: amount divergente não é o que o cliente vê", async () => {
    // Divergência é o cenário que o recuo tem de resolver na direção certa.
    // 61240 centavos é a conta do motor de preço; 999,99 seria um Decimal
    // defasado. Quem ganha é o inteiro.
    prisma.invoice.findMany.mockResolvedValue([
      fatura({ totalCents: 61_240, amount: 999.99 }),
    ]);
    const { invoices } = await loadBilling("org1");
    expect(invoices[0].amount).toBe(612.4);
  });

  it("fatura anterior ao fechamento por linhas lê o Decimal", async () => {
    // `totalCents` nasceu com o fechamento por linhas e tem default 0. Ler só
    // os centavos mostraria R$ 0,00 em toda fatura antiga — foi o que
    // aconteceu no painel de administração antes do mesmo conserto.
    prisma.invoice.findMany.mockResolvedValue([
      fatura({ totalCents: 0, amount: 349, lines: [] }),
    ]);
    const { invoices } = await loadBilling("org1");
    expect(invoices[0].amount).toBe(349);
  });

  it("traz as linhas, na ordem, com os kinds preservados", async () => {
    const { invoices } = await loadBilling("org1");
    expect(invoices[0].lines.map((l) => l.kind)).toEqual([
      "assinatura",
      "participacao",
      "excedente",
    ]);
    expect(invoices[0].lines[2].quantidade).toBe(50);
  });

  it("mostra o NOME do plano faturado, não o slug", async () => {
    // Um cliente já viu "Teste" no portal porque a tela exibia o slug.
    const { invoices } = await loadBilling("org1");
    expect(invoices[0].planName).toBe("Flex");
  });

  it("plano fora do catálogo do banco ainda rende um nome legível", async () => {
    prisma.plan.findMany.mockResolvedValue([]);
    const { invoices } = await loadBilling("org1");
    expect(invoices[0].planName).toBeTruthy();
    expect(invoices[0].planName).not.toBe("");
  });

  it("resolve os nomes em UMA consulta, não uma por fatura", async () => {
    prisma.invoice.findMany.mockResolvedValue([
      fatura({ id: "a", plan: "flex" }),
      fatura({ id: "b", plan: "growth" }),
      fatura({ id: "c", plan: "flex" }),
    ]);
    await loadBilling("org1");
    expect(prisma.plan.findMany).toHaveBeenCalledTimes(1);
    const { where } = prisma.plan.findMany.mock.calls[0][0];
    expect([...where.id.in].sort()).toEqual(["flex", "growth"]);
  });

  it("pede as mais recentes primeiro, com teto", async () => {
    await loadBilling("org1");
    const args = prisma.invoice.findMany.mock.calls[0][0];
    expect(args.orderBy).toEqual({ issuedAt: "desc" });
    expect(args.take).toBeGreaterThan(0);
    expect(args.where).toEqual({ organizationId: "org1" });
  });

  it("fatura antiga, sem linhas, não quebra a tela", async () => {
    // As faturas anteriores ao fechamento por linhas existem em produção.
    prisma.invoice.findMany.mockResolvedValue([fatura({ lines: [] })]);
    const { invoices } = await loadBilling("org1");
    expect(invoices[0].lines).toEqual([]);
    expect(invoices[0].amount).toBeGreaterThan(0);
  });
});
