import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * O número humano da fatura.
 *
 * O que estes testes fixam é a propriedade que `count() + 1` não tinha:
 * **a repetição converge**. Com um buraco na sequência — uma fatura apagada,
 * ou uma emitida pela outra regra que existia — o contador fica
 * permanentemente abaixo do último número usado, e toda tentativa pede um
 * número já tomado. Cinco tentativas, cinco recusas do índice único, exceção:
 * a emissão para de funcionar para aquela empresa e não volta sozinha.
 */

const { prisma } = vi.hoisted(() => ({
  prisma: { invoice: { findFirst: vi.fn() } },
}));

vi.mock("@/lib/db", () => ({ prisma }));

import { proximoNumeroDeFatura } from "@/lib/endurance/invoice-number";

const EM = new Date("2026-06-15T12:00:00Z");

beforeEach(() => vi.clearAllMocks());

describe("proximoNumeroDeFatura", () => {
  it("primeira fatura do ano é 0001", async () => {
    prisma.invoice.findFirst.mockResolvedValue(null);
    expect(await proximoNumeroDeFatura("org_1", EM)).toBe("2026-0001");
  });

  it("segue o MAIOR número emitido, não a contagem", async () => {
    // Sequência com buraco: existem 2 faturas, mas a última é a 0007.
    // `count() + 1` pediria 0003, que já está tomada.
    prisma.invoice.findFirst.mockResolvedValue({ number: "2026-0007" });
    expect(await proximoNumeroDeFatura("org_1", EM)).toBe("2026-0008");
  });

  it("a repetição AVANCE: cada tentativa pede o número seguinte", async () => {
    prisma.invoice.findFirst.mockResolvedValue({ number: "2026-0007" });
    const tentativas = await Promise.all(
      [0, 1, 2, 3, 4].map((t) => proximoNumeroDeFatura("org_1", EM, t)),
    );
    expect(tentativas).toEqual([
      "2026-0008",
      "2026-0009",
      "2026-0010",
      "2026-0011",
      "2026-0012",
    ]);
  });

  it("filtra pelo ano E pela empresa", async () => {
    prisma.invoice.findFirst.mockResolvedValue(null);
    await proximoNumeroDeFatura("org_42", EM);
    expect(prisma.invoice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: "org_42", number: { startsWith: "2026-" } },
        orderBy: { number: "desc" },
      }),
    );
  });

  it("vira o ano e recomeça em 0001", async () => {
    prisma.invoice.findFirst.mockResolvedValue(null);
    expect(
      await proximoNumeroDeFatura("org_1", new Date("2027-01-02T00:00:00Z")),
    ).toBe("2027-0001");
  });

  it("usa o ano UTC, igual à chave de ciclo", async () => {
    prisma.invoice.findFirst.mockResolvedValue(null);
    // 31/12/2026 21h em Brasília já é 01/01/2027 em UTC.
    expect(
      await proximoNumeroDeFatura("org_1", new Date("2027-01-01T00:00:00Z")),
    ).toBe("2027-0001");
  });

  it("número corrompido no banco não vira NaN", async () => {
    prisma.invoice.findFirst.mockResolvedValue({ number: "2026-ABCD" });
    expect(await proximoNumeroDeFatura("org_1", EM)).toBe("2026-0001");
  });

  it("mantém os quatro dígitos com zeros à esquerda", async () => {
    prisma.invoice.findFirst.mockResolvedValue({ number: "2026-0099" });
    expect(await proximoNumeroDeFatura("org_1", EM)).toBe("2026-0100");
  });
});
