import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Prévia do ciclo corrente.
 *
 * O requisito que estes testes guardam é de CONSISTÊNCIA, não de cálculo: a
 * prévia tem de dar o mesmo número que o fechamento daria. Se divergir, o
 * cliente vê um valor na tela e outro na fatura — e isso é pior que não ter
 * prévia nenhuma, porque destrói a confiança no número em vez de só não
 * informar.
 *
 * Por isso a prévia reaproveita `montarLinhas` do fechamento, e por isso aqui
 * se compara uma contra a outra.
 */

const { prisma, condicoesDaAssinatura, vendasElegiveis } = vi.hoisted(() => ({
  prisma: {
    subscription: { findUnique: vi.fn() },
    user: { count: vi.fn() },
  },
  condicoesDaAssinatura: vi.fn(),
  vendasElegiveis: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma }));
vi.mock("@/lib/endurance/plan-store", () => ({ condicoesDaAssinatura }));
vi.mock("@/lib/endurance/usage-metering", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, vendasElegiveis };
});

import { previaDoCiclo } from "@/lib/endurance/cycle-preview";
import { montarLinhas, somaDasLinhas } from "@/lib/endurance/cycle-close";

const INICIO = new Date("2026-12-01T00:00:00Z");
const FIM = new Date("2026-12-31T00:00:00Z");

const FLEX = {
  planId: "flex",
  planName: "Flex",
  planVersionId: "pv_flex_1",
  versao: 1,
  origem: "banco" as const,
  condicoes: {
    estrategia: "HYBRID" as const,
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
};

const GROWTH = {
  ...FLEX,
  planId: "growth",
  planName: "Growth",
  condicoes: {
    estrategia: "FIXED" as const,
    mensalidadeCents: 39_990,
    percentualBps: 0,
    tetoCents: 0,
  },
  entitlements: { ...FLEX.entitlements, fiscalDocs: 1_000, seats: 5 },
};

function assinatura(over: Record<string, unknown> = {}) {
  prisma.subscription.findUnique.mockResolvedValue({
    plan: "flex",
    planVersionId: "pv_flex_1",
    status: "active",
    currentPeriodStart: INICIO,
    currentPeriodEnd: FIM,
    fiscalDocsUsed: 0,
    creditoCents: 0,
    ...over,
  });
}

function medicao(bruto: number, cancelado = 0, vendas = 1) {
  vendasElegiveis.mockResolvedValue({
    inicio: INICIO,
    fim: FIM,
    brutoCents: bruto,
    canceladoCents: cancelado,
    liquidoCents: bruto - cancelado,
    vendas,
    cancelamentos: cancelado ? 1 : 0,
    limitacoes: ["devolução só de estoque não é descontada"],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.user.count.mockResolvedValue(1);
  condicoesDaAssinatura.mockResolvedValue(FLEX);
  medicao(0);
});

describe("consistência com o fechamento", () => {
  it("dá exatamente o que o fechamento daria, nas mesmas condições", async () => {
    assinatura({ fiscalDocsUsed: 250 });
    medicao(10_000_000);

    const p = await previaDoCiclo("org_1");
    const esperado = montarLinhas({
      termos: FLEX,
      vendasElegiveisCents: 10_000_000,
      franquias: [
        {
          recurso: "Documentos fiscais",
          incluido: 200,
          consumido: 250,
          precoUnitarioCents: 25,
        },
      ],
      adicionais: [],
      creditoAplicadoCents: 0,
    });

    expect(p?.totalCents).toBe(esperado.totalCents);
    expect(p?.linhas).toEqual(esperado.linhas);
    // Caso 4 do escopo, pela via da prévia.
    expect(p?.totalCents).toBe(61_240);
  });

  it("a soma das linhas fecha com o total", async () => {
    assinatura({ fiscalDocsUsed: 230 });
    medicao(3_000_000);
    const p = await previaDoCiclo("org_1");
    expect(somaDasLinhas(p!.linhas)).toBe(p!.totalCents);
  });
});

describe("base do percentual", () => {
  it("expõe a base e a contagem de vendas, para o cliente conferir", async () => {
    assinatura();
    medicao(2_000_000, 0, 412);
    const p = await previaDoCiclo("org_1");
    expect(p?.vendasElegiveisCents).toBe(2_000_000);
    expect(p?.vendas).toBe(412);
    expect(p?.temPercentual).toBe(true);
  });

  it("mostra quanto foi descontado de notas canceladas", async () => {
    assinatura();
    medicao(2_000_000, 200_000);
    const p = await previaDoCiclo("org_1");
    expect(p?.canceladoCents).toBe(200_000);
    // Base líquida: R$ 18.000 → 0,5% = R$ 90,00.
    expect(p?.vendasElegiveisCents).toBe(1_800_000);
    expect(p?.totalCents).toBe(23_990);
  });

  it("base negativa não vira cobrança negativa", async () => {
    assinatura();
    medicao(5_000, 205_000);
    const p = await previaDoCiclo("org_1");
    expect(p?.vendasElegiveisCents).toBe(0);
    expect(p?.totalCents).toBe(14_990);
  });

  it("plano fixo não anuncia percentual nem base", async () => {
    assinatura();
    condicoesDaAssinatura.mockResolvedValue(GROWTH);
    medicao(50_000_000);
    const p = await previaDoCiclo("org_1");
    expect(p?.temPercentual).toBe(false);
    expect(p?.totalCents).toBe(39_990);
    expect(p?.linhas).toHaveLength(1);
  });
});

describe("crédito", () => {
  it("crédito parcial: aplica o que cabe e informa o saldo total", async () => {
    assinatura({ creditoCents: 20_000 });
    const p = await previaDoCiclo("org_1");
    // Fatura de R$ 149,90; crédito de R$ 200,00 cobre tudo e sobra.
    expect(p?.creditoDisponivelCents).toBe(20_000);
    expect(p?.creditoAplicadoCents).toBe(14_990);
    expect(p?.totalCents).toBe(0);
  });

  it("crédito menor que a fatura entra inteiro", async () => {
    assinatura({ creditoCents: 5_000 });
    const p = await previaDoCiclo("org_1");
    expect(p?.creditoAplicadoCents).toBe(5_000);
    expect(p?.totalCents).toBe(9_990);
  });

  it("sem crédito não há linha de desconto", async () => {
    assinatura();
    const p = await previaDoCiclo("org_1");
    expect(p?.creditoAplicadoCents).toBe(0);
    expect(p?.linhas.some((l) => l.kind === "desconto")).toBe(false);
  });
});

describe("usuário adicional", () => {
  it("entra na projeção quando passa do plano", async () => {
    assinatura();
    prisma.user.count.mockResolvedValue(5); // plano dá 3
    const p = await previaDoCiclo("org_1");
    const add = p?.linhas.find((l) => l.kind === "adicional");
    expect(add?.totalCents).toBe(7_980);
  });

  it("não consulta usuários quando o plano não vende assento avulso", async () => {
    assinatura();
    condicoesDaAssinatura.mockResolvedValue({
      ...FLEX,
      entitlements: { ...FLEX.entitlements, extraSeatCents: null },
    });
    await previaDoCiclo("org_1");
    expect(prisma.user.count).not.toHaveBeenCalled();
  });
});

describe("guardas", () => {
  it("sem assinatura devolve nulo — a tela não renderiza o cartão", async () => {
    prisma.subscription.findUnique.mockResolvedValue(null);
    expect(await previaDoCiclo("org_1")).toBeNull();
    expect(vendasElegiveis).not.toHaveBeenCalled();
  });

  it("plano inexistente devolve nulo em vez de projetar zero", async () => {
    assinatura();
    condicoesDaAssinatura.mockResolvedValue(null);
    expect(await previaDoCiclo("org_1")).toBeNull();
  });

  it("mede a janela da assinatura, não o mês civil", async () => {
    assinatura();
    await previaDoCiclo("org_1");
    expect(vendasElegiveis).toHaveBeenCalledWith("org_1", INICIO, FIM);
  });

  it("repassa as limitações da medição", async () => {
    assinatura();
    const p = await previaDoCiclo("org_1");
    expect(p?.limitacoes.join(" ")).toMatch(/estoque/);
  });

  it("informa a versão de plano que projetou o valor", async () => {
    assinatura();
    const p = await previaDoCiclo("org_1");
    expect(p?.versao).toBe(1);
    expect(p?.planId).toBe("flex");
  });
});
