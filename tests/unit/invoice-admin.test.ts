import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Leitura de faturas atravessando empresas.
 *
 * Dois requisitos guardados aqui, os dois aprendidos na etapa anterior:
 *
 * 1. O resumo tem de descrever A LISTA, não o universo. Um total que não fecha
 *    com as linhas da tela manda alguém procurar uma diferença que não existe.
 * 2. O nome do plano sai do catálogo do banco. "business" numa tela de
 *    operação é o mesmo defeito que "Teste" no portal do cliente.
 */

const { prismaAdmin } = vi.hoisted(() => ({
  prismaAdmin: {
    invoice: { findMany: vi.fn(), groupBy: vi.fn() },
    planVersion: { findMany: vi.fn() },
    plan: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => ({ prismaAdmin, prisma: prismaAdmin }));

import { listarFaturas, ciclosComFatura } from "@/lib/endurance/invoice-admin";

function fatura(over: Record<string, unknown> = {}) {
  return {
    id: "inv1",
    number: "2026-0005",
    plan: "flex",
    planVersionId: "pv1",
    status: "paga",
    cycleKey: "2026-11-01",
    periodStart: new Date("2026-11-01"),
    periodEnd: new Date("2026-12-01"),
    issuedAt: new Date("2026-12-01"),
    totalCents: 17_176,
    amount: { toFixed: () => "171.76" },
    vendasElegiveisCents: 2_000_000,
    creditoAplicadoCents: 0,
    creditoGeradoCents: 0,
    organization: { name: "Mercado Boa Compra", slug: "mercado-boa-compra" },
    lines: [
      {
        kind: "assinatura",
        descricao: "Assinatura Flex",
        quantidade: 1,
        unitarioCents: 14_990,
        totalCents: 14_990,
      },
      {
        kind: "assinatura",
        descricao: "Assinatura Flex (0,5% de R$ 20.000,00)",
        quantidade: 1,
        unitarioCents: 10_000,
        totalCents: 10_000,
      },
      {
        kind: "desconto",
        descricao: "Crédito de ciclo anterior",
        quantidade: 1,
        unitarioCents: -7_814,
        totalCents: -7_814,
      },
    ],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaAdmin.plan.findMany.mockResolvedValue([
    { id: "flex", name: "Flex" },
    { id: "growth", name: "Growth" },
  ]);
  prismaAdmin.planVersion.findMany.mockResolvedValue([
    { id: "pv1", version: 2 },
  ]);
});

describe("listarFaturas", () => {
  it("resolve nome do plano e versão, e traz as linhas em ordem", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([fatura()]);
    const { faturas } = await listarFaturas();
    expect(faturas[0].planName).toBe("Flex");
    expect(faturas[0].versao).toBe(2);
    expect(faturas[0].linhas).toHaveLength(3);
    expect(prismaAdmin.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          lines: { orderBy: { ordem: "asc" } },
        }),
      }),
    );
  });

  it("plano fora do catálogo não inventa nome", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([
      fatura({ plan: "professional", planVersionId: null }),
    ]);
    const { faturas } = await listarFaturas();
    expect(faturas[0].planName).toBe("");
    expect(faturas[0].versao).toBeNull();
  });

  it("não consulta versões quando nenhuma fatura tem versão", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([
      fatura({ planVersionId: null }),
    ]);
    await listarFaturas();
    expect(prismaAdmin.planVersion.findMany).not.toHaveBeenCalled();
  });

  it("resumo soma exatamente as faturas da lista", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([
      fatura({ id: "a", totalCents: 10_000, status: "paga" }),
      fatura({ id: "b", totalCents: 25_000, status: "pendente" }),
      fatura({ id: "c", totalCents: 5_000, status: "falhou" }),
    ]);
    const { resumo } = await listarFaturas();
    expect(resumo.faturas).toBe(3);
    expect(resumo.totalCents).toBe(40_000);
    // A receber = tudo que não está pago.
    expect(resumo.aReceberCents).toBe(30_000);
    expect(resumo.vendasElegiveisCents).toBe(6_000_000);
  });

  it("aplica os filtros no where e limita a 500 por segurança", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([]);
    await listarFaturas({
      cycleKey: "2026-11-01",
      status: "pendente",
      planId: "flex",
      limite: 9_999,
    });
    expect(prismaAdmin.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { cycleKey: "2026-11-01", status: "pendente", plan: "flex" },
        take: 500,
      }),
    );
  });

  it("sem filtro não restringe nada", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([]);
    await listarFaturas();
    expect(prismaAdmin.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {}, take: 100 }),
    );
  });

  it("lista vazia dá resumo zerado, não NaN", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([]);
    const { resumo } = await listarFaturas();
    expect(resumo).toEqual({
      faturas: 0,
      totalCents: 0,
      aReceberCents: 0,
      vendasElegiveisCents: 0,
      participacaoCents: 0,
    });
  });

  it("soma a participação pela LINHA, não recalculando dos bps", async () => {
    // Recalcular divergiria da fatura sempre que o teto do plano tivesse
    // cortado a parte variável — e um painel que discorda da fatura que o
    // cliente recebeu é pior que um painel sem o número.
    prismaAdmin.invoice.findMany.mockResolvedValue([
      fatura({
        totalCents: 59_990,
        vendasElegiveisCents: 100_000_000,
        lines: [
          { kind: "assinatura", descricao: "Assinatura Flex", quantidade: 1, unitarioCents: 14_990, totalCents: 14_990 },
          { kind: "participacao", descricao: "Participação no faturamento (0,5% de R$ 1.000.000,00)", quantidade: 1, unitarioCents: 45_000, totalCents: 45_000 },
        ],
      }),
    ]);
    const { resumo } = await listarFaturas();
    expect(resumo.participacaoCents).toBe(45_000);
  });

  it("fatura sem parte variável não inventa participação", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([
      fatura({
        totalCents: 39_990,
        lines: [
          { kind: "assinatura", descricao: "Assinatura Growth", quantidade: 1, unitarioCents: 39_990, totalCents: 39_990 },
        ],
      }),
    ]);
    const { resumo } = await listarFaturas();
    expect(resumo.participacaoCents).toBe(0);
  });
});

describe("totalCents com recuo em amount", () => {
  it("usa amount quando totalCents é zero — fatura anterior ao fechamento", async () => {
    // Era isto que fazia a tela mostrar R$ 0,00 nas quatro faturas do
    // staging: totalCents tem default 0 e só o fechamento por linhas o grava.
    prismaAdmin.invoice.findMany.mockResolvedValue([
      fatura({
        totalCents: 0,
        amount: { toFixed: () => "349.00" },
        planVersionId: null,
        lines: [],
      }),
    ]);
    const { faturas, resumo } = await listarFaturas();
    expect(faturas[0].totalCents).toBe(34_900);
    expect(resumo.totalCents).toBe(34_900);
  });

  it("totalCents tem precedência quando existe", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([
      fatura({ totalCents: 17_176, amount: { toFixed: () => "999.99" } }),
    ]);
    const { faturas } = await listarFaturas();
    expect(faturas[0].totalCents).toBe(17_176);
  });

  it("fatura de valor zero de verdade continua zero", async () => {
    prismaAdmin.invoice.findMany.mockResolvedValue([
      fatura({ totalCents: 0, amount: { toFixed: () => "0.00" }, lines: [] }),
    ]);
    const { faturas } = await listarFaturas();
    expect(faturas[0].totalCents).toBe(0);
  });
});

describe("ciclosComFatura", () => {
  it("devolve as chaves de ciclo, mais recente primeiro", async () => {
    prismaAdmin.invoice.groupBy.mockResolvedValue([
      { cycleKey: "2026-12-01" },
      { cycleKey: "2026-11-01" },
    ]);
    expect(await ciclosComFatura()).toEqual(["2026-12-01", "2026-11-01"]);
    expect(prismaAdmin.invoice.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { cycleKey: { not: null } } }),
    );
  });
});
