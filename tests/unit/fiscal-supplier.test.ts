import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Pool global do fornecedor fiscal.
 *
 * A confusão que estes testes impedem: tratar a franquia do fornecedor como se
 * fosse a soma das franquias dos clientes. Não é. Uma é nosso custo,
 * compartilhada; a outra é receita, individual. Dá para pagar excedente ao
 * fornecedor num ciclo em que nenhum cliente estourou a dele.
 */

const { prisma } = vi.hoisted(() => ({
  prisma: {
    fiscalSupplierContract: { findMany: vi.fn() },
    fiscalDocument: { count: vi.fn(), groupBy: vi.fn() },
    invoiceLine: { findMany: vi.fn() },
    planVersion: { findMany: vi.fn() },
  },
}));

// `FiscalSupplierContract` é tabela de plataforma, negada ao papel do app:
// o módulo lê com `prismaAdmin`. Os dois nomes apontam para o mesmo duplo.
vi.mock("@/lib/db", () => ({ prisma, prismaAdmin: prisma }));

import {
  LIMIAR_DE_ALERTA,
  consumoGlobal,
  contratoVigente,
  margemFiscal,
  millicentsParaCents,
  planosComExcedenteDeficitario,
  precoMinimoExcedenteCents,
  saldoDoPool,
} from "@/lib/endurance/fiscal-supplier";

const INICIO = new Date("2026-12-01T00:00:00Z");
const FIM = new Date("2027-01-01T00:00:00Z");

/** Focus NFe Growth, como consta da tabela pública. */
const GROWTH = {
  id: "c1",
  provider: "focusnfe",
  plano: "Growth",
  mensalidadeCents: 57_200, // R$ 572,00
  franquiaDocumentos: 4_000,
  custoExcedenteMillicents: 12_500, // R$ 0,125
  contratado: false,
  vigenteDe: new Date("2026-01-01"),
  vigenteAte: null,
  notes: "referência",
};

function cenario(docs: number, orgs = 3, contrato = GROWTH) {
  prisma.fiscalSupplierContract.findMany.mockResolvedValue([contrato]);
  prisma.fiscalDocument.count.mockResolvedValue(docs);
  prisma.fiscalDocument.groupBy.mockResolvedValue(
    Array.from({ length: orgs }, (_, i) => ({ organizationId: `org_${i}` })),
  );
}

beforeEach(() => vi.clearAllMocks());

describe("unidade de milésimo de centavo", () => {
  it("12500 milésimos é R$ 0,125 por documento", () => {
    expect(millicentsParaCents(12_500)).toBe(12.5);
  });

  it("fração sobrevive — é por isso que o campo não é em centavos", () => {
    // Em centavos inteiros, 12,5 arredondaria para 12 ou 13: num volume de
    // 10.000 documentos, R$ 50 de erro por ciclo, na nossa conta.
    expect(millicentsParaCents(12_500) * 10_000).toBe(125_000);
    expect(12 * 10_000).not.toBe(125_000);
    expect(13 * 10_000).not.toBe(125_000);
  });
});

describe("custo do pool", () => {
  it("dentro da franquia, o custo é só a mensalidade", async () => {
    cenario(3_500);
    const p = await saldoDoPool(INICIO, FIM);
    expect(p?.excedentes).toBe(0);
    expect(p?.custoTotalCents).toBe(57_200);
    expect(p?.saldo).toBe(500);
  });

  it("caso 8 do escopo: 10.000 documentos → R$ 1.322", async () => {
    cenario(10_000);
    const p = await saldoDoPool(INICIO, FIM);
    expect(p?.excedentes).toBe(6_000);
    expect(p?.excedenteCents).toBe(75_000);
    expect(p?.custoTotalCents).toBe(132_200);
  });

  it("estourar a franquia deixa o saldo negativo", async () => {
    cenario(4_500);
    const p = await saldoDoPool(INICIO, FIM);
    expect(p?.saldo).toBe(-500);
    expect(p?.consumo).toBeCloseTo(1.125);
  });

  it("alerta dispara a 80% do pool", async () => {
    cenario(3_199);
    expect((await saldoDoPool(INICIO, FIM))?.alerta).toBe(false);
    cenario(3_200);
    expect((await saldoDoPool(INICIO, FIM))?.alerta).toBe(true);
    expect(LIMIAR_DE_ALERTA).toBe(0.8);
  });

  it("sem contrato cadastrado, devolve nulo em vez de supor preço", async () => {
    prisma.fiscalSupplierContract.findMany.mockResolvedValue([]);
    expect(await saldoDoPool(INICIO, FIM)).toBeNull();
  });
});

describe("o que conta no consumo", () => {
  it("só emissão real em produção", async () => {
    cenario(10);
    await consumoGlobal(INICIO, FIM);
    const where = prisma.fiscalDocument.count.mock.calls[0][0].where;
    // Simulado e homologação não são cobrados pelo fornecedor: contá-los
    // inflaria o custo e esconderia a margem real.
    expect(where.ambiente).toBe("1");
    expect(where.provider).toBe("focusnfe");
    expect(where.dataEmissao).toEqual({ gte: INICIO, lt: FIM });
  });

  it("conta por data de emissão, e cancelada continua contando", async () => {
    cenario(10);
    await consumoGlobal(INICIO, FIM);
    const where = prisma.fiscalDocument.count.mock.calls[0][0].where;
    // O fornecedor cobrou a transmissão; o cancelamento é outra transmissão.
    expect(where.status).toBeUndefined();
    expect(where.dataCancel).toBeUndefined();
  });

  it("informa em quantas empresas o consumo se espalhou", async () => {
    cenario(500, 7);
    const p = await saldoDoPool(INICIO, FIM);
    expect(p?.organizacoes).toBe(7);
  });
});

describe("contrato assinado ganha de referência", () => {
  it("ordena por contratado antes de data", async () => {
    cenario(100);
    await contratoVigente();
    expect(
      prisma.fiscalSupplierContract.findMany.mock.calls[0][0].orderBy,
    ).toEqual([{ contratado: "desc" }, { vigenteDe: "desc" }]);
  });

  it("a margem avisa quando o contrato é só referência", async () => {
    cenario(100);
    prisma.invoiceLine.findMany.mockResolvedValue([]);
    const m = await margemFiscal(INICIO, FIM);
    expect(m?.limitacoes.join(" ")).toMatch(/REFER[ÊE]NCIA/i);
  });

  it("contrato assinado não gera esse aviso", async () => {
    cenario(100, 3, { ...GROWTH, contratado: true });
    prisma.invoiceLine.findMany.mockResolvedValue([]);
    const m = await margemFiscal(INICIO, FIM);
    expect(m?.limitacoes.join(" ")).not.toMatch(/REFER[ÊE]NCIA/i);
  });
});

describe("resultado parcial", () => {
  it("soma a receita das LINHAS de fatura, não de estimativa", async () => {
    cenario(10_000);
    prisma.invoiceLine.findMany.mockResolvedValue([
      { totalCents: 1_250, quantidade: 50 },
      { totalCents: 5_000, quantidade: 200 },
    ]);
    const m = await margemFiscal(INICIO, FIM);
    expect(m?.receitaExcedenteCents).toBe(6_250);
    expect(m?.documentosExcedentesCobrados).toBe(250);
    expect(m?.resultadoParcialCents).toBe(6_250 - 132_200);
  });

  it("declara que não aloca a mensalidade — é o que o torna honesto", async () => {
    cenario(100);
    prisma.invoiceLine.findMany.mockResolvedValue([]);
    const m = await margemFiscal(INICIO, FIM);
    expect(m?.limitacoes.join(" ")).toMatch(/rateio/i);
  });

  it("receita de excedente pode existir com o pool folgado", async () => {
    // O ponto do módulo: as duas franquias são independentes. Aqui o pool está
    // em 2,5% e ainda assim há receita de excedente de clientes.
    cenario(100);
    prisma.invoiceLine.findMany.mockResolvedValue([
      { totalCents: 12_500, quantidade: 500 },
    ]);
    const m = await margemFiscal(INICIO, FIM);
    expect(m?.pool.excedentes).toBe(0);
    expect(m?.receitaExcedenteCents).toBe(12_500);
    expect(m?.resultadoParcialCents).toBe(12_500 - 57_200);
  });
});

describe("trava de preço deficitário", () => {
  it("o mínimo é o dobro do custo por documento", () => {
    expect(precoMinimoExcedenteCents(12_500)).toBe(25);
  });

  it("arredonda para cima — 24,9 centavos não é 24", () => {
    expect(precoMinimoExcedenteCents(12_450)).toBe(25);
  });

  it("R$ 0,25 cobre exatamente o mínimo do Growth", async () => {
    cenario(100);
    prisma.planVersion.findMany.mockResolvedValue([
      { planId: "flex", version: 1, fiscalOverageCents: 25 },
      { planId: "growth", version: 1, fiscalOverageCents: 25 },
    ]);
    expect(await planosComExcedenteDeficitario()).toEqual([]);
  });

  it("acusa plano que cobra abaixo do custo", async () => {
    cenario(100);
    prisma.planVersion.findMany.mockResolvedValue([
      { planId: "flex", version: 1, fiscalOverageCents: 25 },
      { planId: "barato", version: 2, fiscalOverageCents: 10 },
    ]);
    const r = await planosComExcedenteDeficitario();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      planId: "barato",
      versao: 2,
      cobradoCents: 10,
      minimoCents: 25,
    });
  });

  it("sem contrato não acusa ninguém — não há custo com que comparar", async () => {
    prisma.fiscalSupplierContract.findMany.mockResolvedValue([]);
    expect(await planosComExcedenteDeficitario()).toEqual([]);
    expect(prisma.planVersion.findMany).not.toHaveBeenCalled();
  });
});
