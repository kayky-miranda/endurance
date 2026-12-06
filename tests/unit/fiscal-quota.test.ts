import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Cota de documentos fiscais.
 *
 * O que importa aqui, em ordem de dinheiro envolvido:
 *  1. não contar o que não custa (simulado, homologação);
 *  2. não perder contagem quando duas vendas saem juntas;
 *  3. nunca bloquear a emissão — nota barrada é venda barrada;
 *  4. avisar antes da fatura, não depois.
 */

const { prisma, resolvePlanContext } = vi.hoisted(() => ({
  prisma: {
    subscription: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  resolvePlanContext: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma }));
vi.mock("@/lib/endurance/plan-limits", () => ({ resolvePlanContext }));

import {
  documentoCusta,
  getFiscalDocBalance,
  registrarDocumentoFiscal,
} from "@/lib/endurance/fiscal-quota";
import { FISCAL_DOC_OVERAGE, planFiscalDocs } from "@/lib/endurance/billing";

const ORG = "org1";

beforeEach(() => {
  vi.clearAllMocks();
  resolvePlanContext.mockResolvedValue({ plan: "professional" });
  prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
});

describe("documentoCusta — só conta o que gera fatura", () => {
  it("emissão real em produção conta", () => {
    expect(documentoCusta("focusnfe", "1")).toBe(true);
  });

  it("homologação não conta: ensaiar não pode custar ao cliente", () => {
    expect(documentoCusta("focusnfe", "2")).toBe(false);
  });

  it("simulado não conta nem em produção", () => {
    expect(documentoCusta("", "1")).toBe(false);
    expect(documentoCusta("simulado", "1")).toBe(false);
  });
});

describe("getFiscalDocBalance", () => {
  it("devolve o teto do plano e o quanto sobrou", async () => {
    prisma.subscription.findUnique.mockResolvedValue({
      fiscalDocsUsed: 120,
      fiscalDocsSince: new Date(),
    });
    const s = await getFiscalDocBalance(ORG);
    expect(s.included).toBe(planFiscalDocs("professional"));
    expect(s.used).toBe(120);
    expect(s.remaining).toBe(s.included - 120);
    expect(s.overage).toBe(0);
  });

  it("calcula o excedente e o valor a cobrar", async () => {
    const teto = planFiscalDocs("professional");
    prisma.subscription.findUnique.mockResolvedValue({
      fiscalDocsUsed: teto + 40,
      fiscalDocsSince: new Date(),
    });
    const s = await getFiscalDocBalance(ORG);
    expect(s.overage).toBe(40);
    expect(s.overageAmount).toBeCloseTo(40 * FISCAL_DOC_OVERAGE, 2);
    // Remaining nunca fica negativo: a tela mostraria "-40 restantes".
    expect(s.remaining).toBe(0);
  });

  it("janela vencida zera a contagem antes de responder", async () => {
    prisma.subscription.findUnique.mockResolvedValue({
      fiscalDocsUsed: 999,
      fiscalDocsSince: new Date(Date.now() - 31 * 86400_000),
    });
    const s = await getFiscalDocBalance(ORG);
    expect(s.windowExpired).toBe(true);
    expect(s.used).toBe(0);
    expect(s.overage).toBe(0);
  });

  it("plano sem teto não acumula excedente", async () => {
    resolvePlanContext.mockResolvedValue({ plan: "enterprise" });
    prisma.subscription.findUnique.mockResolvedValue({
      fiscalDocsUsed: 50_000,
      fiscalDocsSince: new Date(),
    });
    const s = await getFiscalDocBalance(ORG);
    if (s.included === -1) {
      expect(s.unlimited).toBe(true);
      expect(s.overage).toBe(0);
    } else {
      // Enterprise tem teto: então o excedente precisa ser contado.
      expect(s.overage).toBeGreaterThan(0);
    }
  });
});

describe("registrarDocumentoFiscal", () => {
  it("incrementa de forma atômica, sem ler-somar-gravar", async () => {
    prisma.subscription.update.mockResolvedValue({ fiscalDocsUsed: 7 });
    const r = await registrarDocumentoFiscal(ORG, "professional");

    expect(r.used).toBe(7);
    const arg = prisma.subscription.update.mock.calls[0][0];
    // O banco é quem soma: `increment`, não um número calculado aqui.
    expect(arg.data.fiscalDocsUsed).toEqual({ increment: 1 });
  });

  it("vira a janela vencida sem perder o documento que a virou", async () => {
    prisma.subscription.updateMany.mockResolvedValue({ count: 1 });
    const r = await registrarDocumentoFiscal(ORG, "professional");

    expect(r.used).toBe(1);
    // A virada já grava 1, em vez de zerar e deixar o incremento para depois.
    const arg = prisma.subscription.updateMany.mock.calls[0][0];
    expect(arg.data.fiscalDocsUsed).toBe(1);
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it("marca que excedeu quando passa do teto", async () => {
    const teto = planFiscalDocs("professional");
    prisma.subscription.update.mockResolvedValue({ fiscalDocsUsed: teto + 1 });
    const r = await registrarDocumentoFiscal(ORG, "professional");

    expect(r.excedeu).toBe(true);
    expect(r.aviso).toContain("passou");
  });

  it("não avisa no meio do caminho", async () => {
    prisma.subscription.update.mockResolvedValue({ fiscalDocsUsed: 10 });
    const r = await registrarDocumentoFiscal(ORG, "professional");
    expect(r.excedeu).toBe(false);
    expect(r.aviso).toBe("");
  });

  it("avisa quando está perto do fim da cota", async () => {
    const teto = planFiscalDocs("professional");
    prisma.subscription.update.mockResolvedValue({ fiscalDocsUsed: teto - 3 });
    const r = await registrarDocumentoFiscal(ORG, "professional");
    expect(r.aviso).toContain("Restam 3");
  });

  it("falha do banco não derruba a emissão — a nota já existe na SEFAZ", async () => {
    prisma.subscription.update.mockRejectedValue(new Error("banco fora"));
    const r = await registrarDocumentoFiscal(ORG, "professional");

    // Não lança, não bloqueia: perder a contagem é problema da nossa fatura,
    // não do caixa do cliente.
    expect(r.excedeu).toBe(false);
    expect(r.aviso).toBe("");
  });
});

describe("preço do excedente", () => {
  it("fica acima do custo no provedor, senão cada nota extra é prejuízo", () => {
    const custoNoProvedor = 0.125; // Focus NFe, plano Growth
    expect(FISCAL_DOC_OVERAGE).toBeGreaterThan(custoNoProvedor);
  });
});
