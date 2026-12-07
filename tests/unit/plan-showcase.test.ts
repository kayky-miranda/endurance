import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * A vitrine de planos.
 *
 * O defeito que estes testes existem para impedir: a oferta e a cobrança
 * saírem de fontes diferentes. Antes disto /precos lia o catálogo TypeScript
 * ("Professional, R$ 149,00") enquanto a fatura já saía do banco ("Flex,
 * R$ 149,90 + 0,5%"). A vitrine é a parte com valor jurídico — é a oferta.
 */

const { planosPublicados } = vi.hoisted(() => ({
  planosPublicados: vi.fn(),
}));

vi.mock("@/lib/endurance/plan-store", () => ({ planosPublicados }));

import {
  vitrineDePlanos,
  vitrineDoCatalogo,
  planosAutoContrataveis,
} from "@/lib/endurance/plan-showcase";
import {
  precoEmTexto,
  usuariosEmTexto,
  documentosEmTexto,
} from "@/lib/endurance/plan-price-text";

function versao(over: Record<string, unknown> = {}) {
  return {
    id: "pv_flex",
    version: 1,
    estrategia: "HYBRID",
    mensalidadeCents: 14_990,
    percentualBps: 50,
    tetoCents: 59_990,
    seats: 3,
    extraSeatCents: 3_990,
    aiCredits: 150,
    fiscalDocs: 200,
    fiscalOverageCents: 25,
    adds: [],
    highlights: ["R$ 149,90/mês + 0,5% do faturamento"],
    ...over,
  };
}

function plano(over: Record<string, unknown> = {}) {
  return {
    id: "flex",
    name: "Flex",
    description: "Para quem está começando",
    featured: false,
    contactSales: false,
    status: "active",
    rank: 1,
    versions: [versao()],
    ...over,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("vitrineDePlanos", () => {
  it("monta o card a partir da versão vigente, não do catálogo", async () => {
    planosPublicados.mockResolvedValue([plano()]);
    const [v] = await vitrineDePlanos();
    expect(v.origem).toBe("banco");
    expect(v.name).toBe("Flex");
    expect(v.planVersionId).toBe("pv_flex");
    expect(v.versao).toBe(1);
    expect(v.preco).toEqual({
      forma: "hibrido",
      mensalidadeCents: 14_990,
      percentualBps: 50,
      tetoCents: 59_990,
    });
  });

  it("plano publicado SEM versão vigente não vira card sem preço", async () => {
    planosPublicados.mockResolvedValue([
      plano(),
      plano({ id: "scale", name: "Scale", versions: [] }),
    ]);
    const v = await vitrineDePlanos();
    expect(v.map((p) => p.id)).toEqual(["flex"]);
  });

  it("banco vazio recua para o catálogo em vez de renderizar vitrine vazia", async () => {
    planosPublicados.mockResolvedValue([]);
    const v = await vitrineDePlanos();
    expect(v.length).toBeGreaterThan(0);
    expect(v.every((p) => p.origem === "catalogo")).toBe(true);
  });

  it("banco só com planos sem versão também recua", async () => {
    planosPublicados.mockResolvedValue([plano({ versions: [] })]);
    const v = await vitrineDePlanos();
    expect(v[0].origem).toBe("catalogo");
  });

  it("plano fixo é FIXED, não híbrido com percentual zero", async () => {
    planosPublicados.mockResolvedValue([
      plano({
        id: "growth",
        versions: [
          versao({ estrategia: "FIXED", percentualBps: 0, tetoCents: 0 }),
        ],
      }),
    ]);
    const [v] = await vitrineDePlanos();
    expect(v.preco.forma).toBe("fixo");
  });

  it("contactSales manda o card para sob consulta, qualquer que seja o preço", async () => {
    planosPublicados.mockResolvedValue([plano({ contactSales: true })]);
    const [v] = await vitrineDePlanos();
    expect(v.preco.forma).toBe("sob-consulta");
    // O valor continua acessível: é a FORMA de exibir que muda.
    expect(v.preco.mensalidadeCents).toBe(14_990);
  });
});

describe("vitrineDoCatalogo", () => {
  it("não oferece o Teste como card — os 7 dias não são um plano", () => {
    expect(vitrineDoCatalogo().map((p) => p.id)).not.toContain("starter");
  });

  it("converte o preço em reais para centavos inteiros", () => {
    const pro = vitrineDoCatalogo().find((p) => p.id === "professional");
    expect(pro?.preco.mensalidadeCents).toBe(14_900);
    expect(pro?.preco.percentualBps).toBe(0);
  });
});

describe("planosAutoContrataveis", () => {
  it("tira os que exigem falar com vendas", async () => {
    planosPublicados.mockResolvedValue([
      plano(),
      plano({ id: "enterprise", name: "Enterprise", contactSales: true }),
    ]);
    const v = await planosAutoContrataveis();
    expect(v.map((p) => p.id)).toEqual(["flex"]);
  });
});

describe("precoEmTexto", () => {
  const base = { mensalidadeCents: 14_990, percentualBps: 50, tetoCents: 59_990 };

  it("híbrido mostra o percentual JUNTO do fixo, nunca escondido", () => {
    const t = precoEmTexto({ ...base, forma: "hibrido" });
    expect(t.principal).toMatch(/149,90/);
    expect(t.sufixo).toBe("/mês");
    expect(t.variavel).toBe("+ 0,5% do faturamento");
    expect(t.teto).toMatch(/599,90/);
  });

  it("corta o zero à direita do percentual: 0,5% e não 0,50%", () => {
    expect(
      precoEmTexto({ ...base, forma: "hibrido" }).variavel,
    ).toBe("+ 0,5% do faturamento");
    expect(
      precoEmTexto({ ...base, forma: "hibrido", percentualBps: 125 }).variavel,
    ).toBe("+ 1,25% do faturamento");
  });

  it("fixo não anuncia percentual nem teto", () => {
    const t = precoEmTexto({ ...base, forma: "fixo", percentualBps: 0 });
    expect(t.variavel).toBeNull();
    expect(t.teto).toBeNull();
  });

  it("híbrido sem teto omite a garantia em vez de escrever 'até R$ 0,00'", () => {
    const t = precoEmTexto({ ...base, forma: "hibrido", tetoCents: 0 });
    expect(t.teto).toBeNull();
  });

  it("sob consulta não mostra número", () => {
    const t = precoEmTexto({ ...base, forma: "sob-consulta" });
    expect(t.principal).toBe("Sob consulta");
    expect(t.variavel).toBeNull();
  });

  it("grátis diz por quanto tempo", () => {
    const t = precoEmTexto({
      forma: "gratis",
      mensalidadeCents: 0,
      percentualBps: 0,
      tetoCents: 0,
    });
    expect(t.principal).toBe("Grátis");
    expect(t.sufixo).toBe("por 7 dias");
  });

  it("só uso traz o percentual como número principal", () => {
    const t = precoEmTexto({ ...base, forma: "uso", mensalidadeCents: 0 });
    expect(t.principal).toBe("0,5% do faturamento");
    expect(t.teto).toMatch(/599,90/);
  });
});

describe("textos de franquia", () => {
  it("0 assentos é ilimitado, não zero", () => {
    expect(usuariosEmTexto(0)).toBe("Usuários ilimitados");
    expect(usuariosEmTexto(3)).toBe("Até 3 usuários");
  });

  it("-1 documento é sem teto, e milhar sai com separador", () => {
    expect(documentosEmTexto(-1)).toBe("Documentos fiscais ilimitados");
    expect(documentosEmTexto(2000)).toMatch(/2\.000 documentos fiscais/);
  });
});
