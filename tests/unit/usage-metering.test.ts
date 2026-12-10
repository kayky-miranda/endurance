import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Medição de uso.
 *
 * O que está em jogo: este número multiplica por 0,5% a fatura de todo cliente
 * no plano híbrido. Um centavo de erro de conversão aqui não fica num centavo —
 * fica num centavo POR CLIENTE, POR CICLO, para sempre.
 *
 * Em ordem de risco:
 *  1. converter Decimal sem passar por float;
 *  2. medir a janela da ASSINATURA, não o mês civil;
 *  3. reconhecer cancelamento no ciclo em que aconteceu;
 *  4. não deixar crédito virar cobrança negativa.
 */

const { prisma } = vi.hoisted(() => ({
  prisma: {
    sale: { aggregate: vi.fn() },
    fiscalDocument: { aggregate: vi.fn() },
    subscription: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => ({ prisma }));

import {
  baseParaCobranca,
  decimalParaCents,
  vendasElegiveis,
  vendasElegiveisDoCiclo,
} from "@/lib/endurance/usage-metering";
import { montarFatura, aplicarBps } from "@/lib/endurance/billing-engine";

/** Dublê do Decimal do Prisma: só o que o módulo usa. */
const dec = (s: string) => ({ toFixed: () => s }) as never;

const INICIO = new Date("2026-12-01T00:00:00Z");
const FIM = new Date("2027-01-01T00:00:00Z");

function medir(
  bruto: string | null,
  cancelado: string | null,
  n = 1,
  c = 0,
  vendaCanceladaSemNota: string | null = null,
) {
  // Duas somas de venda: o bruto (por data da venda) e as canceladas sem nota
  // (por data do cancelamento). Diferenciadas pelo filtro.
  prisma.sale.aggregate.mockImplementation(
    async (a: { where: { canceledAt?: unknown } }) =>
      a.where.canceledAt
        ? {
            _sum: {
              total: vendaCanceladaSemNota == null ? null : dec(vendaCanceladaSemNota),
            },
            _count: vendaCanceladaSemNota == null ? 0 : 1,
          }
        : { _sum: { total: bruto == null ? null : dec(bruto) }, _count: n },
  );
  prisma.fiscalDocument.aggregate.mockResolvedValue({
    _sum: { valorTotal: cancelado == null ? null : dec(cancelado) },
    _count: c,
  });
  return vendasElegiveis("org_1", INICIO, FIM);
}

beforeEach(() => vi.clearAllMocks());

describe("venda cancelada (D64)", () => {
  it("o bruto inclui a venda cancelada depois — ela aconteceu no ciclo", async () => {
    await medir("100.00", null);
    const bruto = prisma.sale.aggregate.mock.calls.find(
      (c: any[]) => "createdAt" in c[0].where,
    )![0].where;
    expect("canceledAt" in bruto).toBe(true);
    expect(bruto.canceledAt).toBeUndefined();
  });

  it("cancelada SEM nota é descontada pela data do cancelamento", async () => {
    const m = await medir("100.00", null, 2, 0, "30.00");
    expect(m.canceladoCents).toBe(3000);
    expect(m.liquidoCents).toBe(7000);
    expect(m.cancelamentos).toBe(1);
    const filtro = prisma.sale.aggregate.mock.calls.find(
      (c: any[]) => c[0].where.canceledAt,
    )![0].where;
    expect(filtro.canceledAt).toEqual({ gte: INICIO, lt: FIM });
    // Com nota, o desconto já vem da nota cancelada — não pode somar de novo.
    expect(filtro.fiscalDoc).toEqual({ is: null });
  });

  it("nota cancelada + venda cancelada sem nota somam, sem dobrar", async () => {
    const m = await medir("200.00", "50.00", 3, 1, "20.00");
    expect(m.canceladoCents).toBe(7000);
    expect(m.liquidoCents).toBe(13000);
  });
});

describe("conversão de Decimal", () => {
  it("nulo é zero, não NaN — mês sem venda nenhuma", async () => {
    expect(decimalParaCents(null)).toBe(0);
    const m = await medir(null, null, 0, 0);
    expect(m.brutoCents).toBe(0);
    expect(m.liquidoCents).toBe(0);
  });

  it("centavos sobrevivem à conversão", async () => {
    const m = await medir("18437.19", null, 412);
    expect(m.brutoCents).toBe(1_843_719);
  });

  it("o valor que o float estraga passa inteiro", async () => {
    // 0,5% de R$ 20.000 em float dá 100.00000000000001.
    const m = await medir("20000.00", null);
    expect(m.brutoCents).toBe(2_000_000);
    expect(aplicarBps(m.brutoCents, 50)).toBe(10_000);
  });
});

describe("cancelamento", () => {
  it("é subtraído do bruto", async () => {
    const m = await medir("20000.00", "2000.00", 300, 4);
    expect(m.canceladoCents).toBe(200_000);
    expect(m.liquidoCents).toBe(1_800_000);
    expect(m.cancelamentos).toBe(4);
  });

  it("reproduz o caso 7 do escopo: R$ 239,90", async () => {
    const m = await medir("20000.00", "2000.00");
    const f = montarFatura({
      condicoes: {
        estrategia: "HYBRID",
        mensalidadeCents: 14_990,
        percentualBps: 50,
        tetoCents: 59_990,
      },
      vendasElegiveisCents: baseParaCobranca(m),
    });
    expect(f.totalCents).toBe(23_990);
  });

  it("é filtrado pela data do CANCELAMENTO, não pela data da venda", async () => {
    await medir("1000.00", "100.00");
    const where = prisma.fiscalDocument.aggregate.mock.calls[0][0].where;
    // Filtrar por dataEmissao mudaria o valor de um ciclo já faturado.
    expect(where.dataCancel).toEqual({ gte: INICIO, lt: FIM });
    expect(where.status).toBe("cancelada");
  });

  it("só nota cancelada conta — autorizada não vira desconto", async () => {
    await medir("1000.00", null);
    const where = prisma.fiscalDocument.aggregate.mock.calls[0][0].where;
    expect(where.status).toBe("cancelada");
  });
});

describe("base negativa", () => {
  it("cancelar venda de mês anterior deixa o líquido negativo, e isso aparece", async () => {
    const m = await medir("500.00", "3000.00", 8, 2);
    // O sinal é preservado de propósito: é um crédito devido ao cliente.
    expect(m.liquidoCents).toBe(-250_000);
  });

  it("mas a base de cobrança é zero, nunca negativa", async () => {
    const m = await medir("500.00", "3000.00");
    expect(baseParaCobranca(m)).toBe(0);
    const f = montarFatura({
      condicoes: {
        estrategia: "HYBRID",
        mensalidadeCents: 14_990,
        percentualBps: 50,
        tetoCents: 59_990,
      },
      vendasElegiveisCents: baseParaCobranca(m),
    });
    // Cobra a mensalidade e não inventa percentual negativo.
    expect(f.totalCents).toBe(14_990);
  });
});

describe("janela do ciclo", () => {
  it("usa o período da assinatura, não o mês civil", async () => {
    const ps = new Date("2026-11-20T00:00:00Z");
    const pe = new Date("2026-12-20T00:00:00Z");
    prisma.subscription.findUnique.mockResolvedValue({
      currentPeriodStart: ps,
      currentPeriodEnd: pe,
    });
    prisma.sale.aggregate.mockResolvedValue({
      _sum: { total: dec("100.00") },
      _count: 1,
    });
    prisma.fiscalDocument.aggregate.mockResolvedValue({
      _sum: { valorTotal: null },
      _count: 0,
    });

    const m = await vendasElegiveisDoCiclo("org_1");
    expect(m?.inicio).toBe(ps);
    expect(m?.fim).toBe(pe);
    expect(prisma.sale.aggregate.mock.calls[0][0].where.createdAt).toEqual({
      gte: ps,
      lt: pe,
    });
  });

  it("fim é exclusivo: a venda do primeiro instante do ciclo seguinte não entra", async () => {
    await medir("1000.00", null);
    const where = prisma.sale.aggregate.mock.calls[0][0].where;
    expect(where.createdAt.lt).toBe(FIM);
    expect(where.createdAt.lte).toBeUndefined();
  });

  it("organização sem assinatura devolve nulo em vez de medir o mundo", async () => {
    prisma.subscription.findUnique.mockResolvedValue(null);
    expect(await vendasElegiveisDoCiclo("org_1")).toBeNull();
    expect(prisma.sale.aggregate).not.toHaveBeenCalled();
  });

  it("mede só a organização pedida", async () => {
    await medir("1000.00", null);
    expect(prisma.sale.aggregate.mock.calls[0][0].where.organizationId).toBe(
      "org_1",
    );
    expect(
      prisma.fiscalDocument.aggregate.mock.calls[0][0].where.organizationId,
    ).toBe("org_1");
  });
});

describe("limitações declaradas", () => {
  it("a medição diz o que não vê", async () => {
    const m = await medir("1000.00", null);
    // Devolução que só volta ao estoque não tem valor registrado em lugar
    // nenhum. Enquanto for assim, isto tem de sair no relatório.
    expect(m.limitacoes.length).toBeGreaterThan(0);
    expect(m.limitacoes.join(" ")).toMatch(/estoque/i);
  });
});
