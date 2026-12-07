import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Unificação das franquias: cota e fatura leem do MESMO lugar.
 *
 * O defeito que isto corrige era silencioso. A fatura já usava a versão de
 * plano contratada; as cotas liam o catálogo TypeScript pelo NOME do plano.
 * Então era possível cobrar pela franquia de uma versão e limitar pela de
 * outra — e, como os dois números coincidiam nos planos legados, nada
 * aparecia até alguém vender um plano com franquia diferente.
 */

const { prisma, resolvePlanContext } = vi.hoisted(() => ({
  prisma: {
    subscription: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    planVersion: { findUnique: vi.fn() },
  },
  resolvePlanContext: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma }));
vi.mock("@/lib/endurance/plan-limits", () => ({ resolvePlanContext }));

import { getAiBalance } from "@/lib/endurance/ai-credits";
import { getFiscalDocBalance } from "@/lib/endurance/fiscal-quota";
import { entitlementsDaOrganizacao } from "@/lib/endurance/plan-store";
import { planAiCredits, planFiscalDocs } from "@/lib/endurance/billing";

/** Versão "Growth" fictícia com franquias que NÃO existem no catálogo TS. */
const VERSAO = {
  id: "pv_1",
  planId: "growth",
  version: 1,
  effectiveFrom: new Date("2026-12-01"),
  effectiveTo: null,
  estrategia: "FIXED",
  mensalidadeCents: 39_990,
  percentualBps: 0,
  tetoCents: 0,
  seats: 5,
  extraSeatCents: 3_990,
  aiCredits: 777, // nenhum plano do catálogo tem 777
  fiscalDocs: 1_000,
  fiscalOverageCents: 31, // nem R$ 0,31 de excedente
  adds: [],
  highlights: [],
  notes: "",
  createdAt: new Date(),
};

/** Assinatura que aponta para a versão, com a janela de consumo aberta. */
function comVersao(over: Record<string, unknown> = {}) {
  prisma.subscription.findUnique.mockResolvedValue({
    plan: "growth",
    planVersionId: "pv_1",
    aiCreditsUsed: 0,
    aiCreditsSince: new Date(),
    fiscalDocsUsed: 0,
    fiscalDocsSince: new Date(),
    ...over,
  });
  prisma.planVersion.findUnique.mockResolvedValue(VERSAO);
}

/** Assinatura antiga: sem versão, lê o catálogo. */
function semVersao(plan = "professional", over: Record<string, unknown> = {}) {
  prisma.subscription.findUnique.mockResolvedValue({
    plan,
    planVersionId: null,
    aiCreditsUsed: 0,
    aiCreditsSince: new Date(),
    fiscalDocsUsed: 0,
    fiscalDocsSince: new Date(),
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resolvePlanContext.mockResolvedValue({ plan: "professional" });
});

describe("resolvedor único", () => {
  it("devolve as franquias da versão contratada", async () => {
    comVersao();
    const e = await entitlementsDaOrganizacao("org_1");
    expect(e).toMatchObject({
      aiCredits: 777,
      fiscalDocs: 1_000,
      fiscalOverageCents: 31,
      seats: 5,
    });
  });

  it("sem assinatura devolve nulo — o chamador decide o que isso significa", async () => {
    prisma.subscription.findUnique.mockResolvedValue(null);
    expect(await entitlementsDaOrganizacao("org_1")).toBeNull();
  });
});

describe("créditos de IA", () => {
  it("o teto vem da versão, não do nome do plano", async () => {
    comVersao();
    const b = await getAiBalance("org_1");
    expect(b.included).toBe(777);
    // E não o do catálogo, que é o que ele lia antes.
    expect(b.included).not.toBe(planAiCredits("professional"));
  });

  it("contrato sem versão continua lendo o catálogo", async () => {
    semVersao("business");
    resolvePlanContext.mockResolvedValue({ plan: "business" });
    const b = await getAiBalance("org_1");
    expect(b.included).toBe(planAiCredits("business"));
  });

  it("consumo já gasto é descontado do teto da versão", async () => {
    comVersao({ aiCreditsUsed: 700 });
    const b = await getAiBalance("org_1");
    expect(b.remaining).toBe(77);
  });

  it("-1 na versão significa sem teto", async () => {
    prisma.subscription.findUnique.mockResolvedValue({
      plan: "growth",
      planVersionId: "pv_1",
      aiCreditsUsed: 9_999,
      aiCreditsSince: new Date(),
    });
    prisma.planVersion.findUnique.mockResolvedValue({
      ...VERSAO,
      aiCredits: -1,
    });
    const b = await getAiBalance("org_1");
    expect(b.unlimited).toBe(true);
    expect(b.remaining).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("cota de documentos fiscais", () => {
  it("teto e preço do excedente vêm da versão", async () => {
    comVersao({ fiscalDocsUsed: 1_010 });
    const s = await getFiscalDocBalance("org_1");
    expect(s.included).toBe(1_000);
    expect(s.overage).toBe(10);
    expect(s.overageUnitAmount).toBe(0.31);
    // 10 × R$ 0,31. Com a constante antiga daria R$ 2,50.
    expect(s.overageAmount).toBe(3.1);
  });

  it("contrato sem versão continua no catálogo e na constante", async () => {
    semVersao("professional", { fiscalDocsUsed: 310 });
    resolvePlanContext.mockResolvedValue({ plan: "professional" });
    const s = await getFiscalDocBalance("org_1");
    expect(s.included).toBe(planFiscalDocs("professional"));
    expect(s.overageUnitAmount).toBe(0.25);
  });

  it("o preço que a tela mostra é o que a fatura cobra", async () => {
    // Era o risco concreto: a tela lia a constante e a fatura lia a versão.
    comVersao({ fiscalDocsUsed: 1_100 });
    const s = await getFiscalDocBalance("org_1");
    expect(s.overageAmount).toBe(
      Math.round(s.overage * s.overageUnitAmount * 100) / 100,
    );
  });

  it("cota não bloqueia: estourada, segue informando", async () => {
    comVersao({ fiscalDocsUsed: 5_000 });
    const s = await getFiscalDocBalance("org_1");
    expect(s.remaining).toBe(0);
    expect(s.overage).toBe(4_000);
    // Nenhuma exceção, nenhum sinal de bloqueio — nota barrada é venda barrada.
    expect(s.unlimited).toBe(false);
  });
});
