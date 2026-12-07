import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * O relatório de saúde diz de onde vem o catálogo comercial.
 *
 * Existe por um incidente real: migração e seed aplicados em produção,
 * catálogo correto no banco conferido por script, e a produção servindo os
 * planos antigos — sem um único erro visível, porque o recuo ao catálogo
 * TypeScript é silencioso de propósito e `/precos` responde 200 nos dois
 * casos. De fora, as duas situações eram indistinguíveis.
 */

const { prisma } = vi.hoisted(() => ({
  prisma: { $queryRaw: vi.fn(), plan: { count: vi.fn() } },
}));
vi.mock("@/lib/db", () => ({ prisma, prismaAdmin: prisma }));

import { getHealthReport } from "@/lib/health";

const catalogo = async () =>
  (await getHealthReport()).checks.find((c) => c.key === "catalogo")!;

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$queryRaw.mockResolvedValue([{ "?column?": 1 }]);
});

describe("origem do catálogo", () => {
  it("com planos publicados, diz que vem do banco e quantos", async () => {
    prisma.plan.count.mockResolvedValue(3);
    const c = await catalogo();
    expect(c.level).toBe("ok");
    expect(c.detail).toContain("Do banco");
    expect(c.detail).toContain("3");
  });

  it("banco sem plano publicado é INFO, não falha", async () => {
    // Migrou e esqueceu de semear: o site está de pé servindo o catálogo do
    // código. É o estado que precisa ser visível, não o que derruba o monitor.
    prisma.plan.count.mockResolvedValue(0);
    const c = await catalogo();
    expect(c.level).toBe("info");
    expect(c.detail).toContain("catálogo do código");
  });

  it("tabela inexistente aponta a migração que falta", async () => {
    prisma.plan.count.mockRejectedValue(
      new Error("The table `endurance_main.Plan` does not exist"),
    );
    const c = await catalogo();
    expect(c.level).toBe("info");
    expect(c.detail).toContain("falta migrar");
  });

  it("qualquer outra falha ainda avisa do recuo, sem derrubar o relatório", async () => {
    prisma.plan.count.mockRejectedValue(new Error("permission denied"));
    const r = await getHealthReport();
    const c = r.checks.find((x) => x.key === "catalogo")!;
    expect(c.level).toBe("info");
    expect(c.detail).toContain("catálogo do código");
    // `ok` continua true: recuo é degradação, não queda. Marcar como down
    // faria o monitor de uptime acusar incidente de um site que está de pé.
    expect(r.ok).toBe(true);
  });

  it("banco fora do ar continua derrubando o relatório", async () => {
    prisma.$queryRaw.mockRejectedValue(new Error("sem conexão"));
    prisma.plan.count.mockResolvedValue(3);
    expect((await getHealthReport()).ok).toBe(false);
  });
});
