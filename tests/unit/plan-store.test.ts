import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Catálogo comercial: banco × TypeScript.
 *
 * O risco que estes testes guardam não é de cálculo — é de REPRECIFICAR quem
 * já é cliente. Um contrato antigo tem de continuar valendo pelo que foi
 * assinado, e a versão contratada tem de ganhar da tabela vigente.
 */

const { prisma } = vi.hoisted(() => ({
  prisma: {
    planVersion: { findUnique: vi.fn(), findFirst: vi.fn() },
    plan: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => ({ prisma }));

import {
  condicoesDaAssinatura,
  termosDaVersao,
  termosDoCatalogo,
  versaoVigente,
  FISCAL_OVERAGE_PADRAO_CENTS,
} from "@/lib/endurance/plan-store";
import { montarFatura } from "@/lib/endurance/billing-engine";
import { planById } from "@/lib/endurance/billing";

const VERSAO_FLEX = {
  id: "pv_flex_1",
  planId: "flex",
  version: 1,
  effectiveFrom: new Date("2026-12-06"),
  effectiveTo: null,
  estrategia: "HYBRID",
  mensalidadeCents: 14_990,
  percentualBps: 50,
  tetoCents: 59_990,
  seats: 3,
  extraSeatCents: 3_990,
  aiCredits: 150,
  fiscalDocs: 200,
  fiscalOverageCents: 25,
  adds: ["data.export"],
  highlights: [],
  notes: "",
  createdAt: new Date(),
};

beforeEach(() => vi.clearAllMocks());

describe("fallback para o catálogo TypeScript", () => {
  it("assinatura sem versão lê o catálogo e não toca no banco", async () => {
    const t = await condicoesDaAssinatura({
      plan: "professional",
      planVersionId: null,
    });
    expect(t?.origem).toBe("catalogo");
    expect(prisma.planVersion.findUnique).not.toHaveBeenCalled();
  });

  it("o preço do catálogo chega em centavos sem perder um centavo", () => {
    const t = termosDoCatalogo("professional");
    const p = planById("professional");
    // Se o catálogo for reajustado, este teste acompanha — o que ele garante é
    // a conversão, não o número.
    expect(t?.condicoes.mensalidadeCents).toBe(
      Math.round((p?.priceMonthly ?? 0) * 100),
    );
  });

  it("todo plano do catálogo é FIXED: o híbrido nasce no banco", () => {
    for (const id of ["starter", "professional", "business", "enterprise"]) {
      const t = termosDoCatalogo(id);
      expect(t?.condicoes.estrategia).toBe("FIXED");
      expect(t?.condicoes.percentualBps).toBe(0);
      expect(t?.condicoes.tetoCents).toBe(0);
    }
  });

  it("as franquias do catálogo passam intactas", () => {
    const t = termosDoCatalogo("business");
    const p = planById("business");
    expect(t?.entitlements.seats).toBe(p?.seats);
    expect(t?.entitlements.aiCredits).toBe(p?.aiCredits);
    expect(t?.entitlements.fiscalDocs).toBe(p?.fiscalDocs);
    expect(t?.entitlements.adds).toEqual(p?.adds);
    expect(t?.entitlements.fiscalOverageCents).toBe(FISCAL_OVERAGE_PADRAO_CENTS);
  });

  it("plano inexistente devolve nulo em vez de cobrar zero", async () => {
    expect(termosDoCatalogo("plano_que_nao_existe")).toBeNull();
    // `asPlanId` normaliza desconhecido para "starter"? Não deve: cobrar o
    // plano errado é pior que falhar e ser investigado.
    const t = await condicoesDaAssinatura({
      plan: "plano_que_nao_existe",
      planVersionId: null,
    });
    expect(t).toBeNull();
  });
});

describe("versão contratada manda", () => {
  it("a versão vence o catálogo, mesmo com o mesmo nome de plano", async () => {
    prisma.planVersion.findUnique.mockResolvedValue({
      ...VERSAO_FLEX,
      planId: "professional",
      mensalidadeCents: 9_900, // preço antigo, congelado no contrato
    });
    const t = await condicoesDaAssinatura({
      plan: "professional",
      planVersionId: "pv_antigo",
    });
    expect(t?.origem).toBe("banco");
    expect(t?.condicoes.mensalidadeCents).toBe(9_900);
  });

  it("versão encerrada continua valendo para quem a contratou", async () => {
    prisma.planVersion.findUnique.mockResolvedValue({
      ...VERSAO_FLEX,
      effectiveTo: new Date("2026-01-01"), // vencida há quase um ano
    });
    const t = await termosDaVersao("pv_flex_1");
    expect(t).not.toBeNull();
    expect(t?.condicoes.mensalidadeCents).toBe(14_990);
  });

  it("versão sumida cai no catálogo em vez de deixar de cobrar", async () => {
    prisma.planVersion.findUnique.mockResolvedValue(null);
    const t = await condicoesDaAssinatura({
      plan: "business",
      planVersionId: "pv_fantasma",
    });
    expect(t?.origem).toBe("catalogo");
    expect(t?.condicoes.mensalidadeCents).toBeGreaterThan(0);
  });

  it("estratégia inválida no banco vira FIXED, não quebra a cobrança", async () => {
    prisma.planVersion.findUnique.mockResolvedValue({
      ...VERSAO_FLEX,
      estrategia: "PERCENTUAL_LUNAR",
    });
    const t = await termosDaVersao("pv_flex_1");
    // FIXED é o degrau seguro: cobra a mensalidade e não inventa percentual.
    expect(t?.condicoes.estrategia).toBe("FIXED");
    const f = montarFatura({
      condicoes: t!.condicoes,
      vendasElegiveisCents: 10_000_000,
    });
    expect(f.totalCents).toBe(14_990);
  });
});

describe("versão vigente — o que um contrato novo recebe", () => {
  it("havendo duas vigentes, vale a de maior número", async () => {
    prisma.planVersion.findFirst.mockResolvedValue({
      ...VERSAO_FLEX,
      id: "pv_flex_2",
      version: 2,
    });
    prisma.planVersion.findUnique.mockResolvedValue({
      ...VERSAO_FLEX,
      id: "pv_flex_2",
      version: 2,
    });
    const t = await versaoVigente("flex");
    expect(t?.versao).toBe(2);
    expect(prisma.planVersion.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { version: "desc" } }),
    );
  });

  it("plano sem versão vigente devolve nulo", async () => {
    prisma.planVersion.findFirst.mockResolvedValue(null);
    expect(await versaoVigente("flex")).toBeNull();
  });
});

describe("as condições do banco atravessam o motor de preço", () => {
  it("Flex do banco reproduz o caso 3 do escopo: teto em R$ 599,90", async () => {
    prisma.planVersion.findUnique.mockResolvedValue(VERSAO_FLEX);
    const t = await termosDaVersao("pv_flex_1");
    const f = montarFatura({
      condicoes: t!.condicoes,
      vendasElegiveisCents: 10_000_000, // R$ 100.000
      franquias: [
        {
          recurso: "Documentos fiscais",
          incluido: t!.entitlements.fiscalDocs,
          consumido: 250,
          precoUnitarioCents: t!.entitlements.fiscalOverageCents,
        },
      ],
    });
    // Caso 4 do escopo, montado inteiro a partir do banco.
    expect(f.assinatura.totalCents).toBe(59_990);
    expect(f.totalCents).toBe(61_240);
  });
});
