import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * A ponte entre a vitrine e a assinatura.
 *
 * Dois defeitos que estes testes existem para impedir:
 *
 * 1. A vitrine oferecer um plano que a contratação recusa. Os dois catálogos
 *    discordando no clique em comprar é o pior momento possível.
 * 2. A assinatura nascer sem `planVersionId`. O contrato apontando para lugar
 *    nenhum faz a cobrança recair no catálogo TypeScript, onde Flex não
 *    existe — é como o portal dizia "Plano atual: Teste, grátis" para quem
 *    pagava R$ 149,90.
 */

const { vitrineDePlanos, versaoVigente, termosDoCatalogo } = vi.hoisted(() => ({
  vitrineDePlanos: vi.fn(),
  versaoVigente: vi.fn(),
  termosDoCatalogo: vi.fn(),
}));

vi.mock("@/lib/endurance/plan-showcase", () => ({ vitrineDePlanos }));
vi.mock("@/lib/endurance/plan-store", () => ({
  versaoVigente,
  termosDoCatalogo,
}));

import {
  termosParaContratar,
  termosParaContratarComRecuo,
} from "@/lib/endurance/plan-contract";

function oferta(over: Record<string, unknown> = {}) {
  return {
    id: "flex",
    name: "Flex",
    contactSales: false,
    origem: "banco",
    preco: {
      forma: "hibrido",
      mensalidadeCents: 14_990,
      percentualBps: 50,
      tetoCents: 59_990,
    },
    ...over,
  };
}

function termos(over: Record<string, unknown> = {}) {
  return {
    planId: "flex",
    planName: "Flex",
    planVersionId: "pv_flex_1",
    versao: 1,
    origem: "banco",
    condicoes: {
      estrategia: "HYBRID",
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
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vitrineDePlanos.mockResolvedValue([oferta()]);
  versaoVigente.mockResolvedValue(termos());
});

describe("termosParaContratar", () => {
  it("devolve a versão vigente, para a assinatura nascer amarrada a ela", async () => {
    const c = await termosParaContratar("flex");
    expect(c?.termos.planVersionId).toBe("pv_flex_1");
    expect(c?.termos.versao).toBe(1);
  });

  it("devolve planRefId quando os termos vieram do banco", async () => {
    // A FK exige a linha `Plan`. Preenchê-la sem essa garantia derrubaria a
    // contratação com violação de chave estrangeira — em produção a tabela
    // `Plan` nem existe ainda (B1).
    expect((await termosParaContratar("flex"))?.planRefId).toBe("flex");
  });

  it("o gateway recebe SÓ a parte fixa do híbrido", async () => {
    const c = await termosParaContratar("flex");
    expect(c?.recorrenteCents).toBe(14_990);
    // E o chamador fica sabendo que falta cobrar o resto.
    expect(c?.temParteVariavel).toBe(true);
  });

  it("plano fixo não anuncia parte variável", async () => {
    vitrineDePlanos.mockResolvedValue([
      oferta({ id: "growth", preco: { ...oferta().preco, forma: "fixo" } }),
    ]);
    versaoVigente.mockResolvedValue(
      termos({
        planId: "growth",
        condicoes: {
          estrategia: "FIXED",
          mensalidadeCents: 39_990,
          percentualBps: 0,
          tetoCents: 0,
        },
      }),
    );
    const c = await termosParaContratar("growth");
    expect(c?.recorrenteCents).toBe(39_990);
    expect(c?.temParteVariavel).toBe(false);
  });

  it("USAGE_BASED não cria cobrança recorrente de mensalidade", async () => {
    versaoVigente.mockResolvedValue(
      termos({
        condicoes: {
          estrategia: "USAGE_BASED",
          mensalidadeCents: 0,
          percentualBps: 150,
          tetoCents: 0,
        },
      }),
    );
    const c = await termosParaContratar("flex");
    expect(c?.recorrenteCents).toBe(0);
    expect(c?.temParteVariavel).toBe(true);
  });

  it("recusa plano que não está na vitrine — aposentado, rascunho ou inexistente", async () => {
    vitrineDePlanos.mockResolvedValue([]);
    expect(await termosParaContratar("business")).toBeNull();
    expect(versaoVigente).not.toHaveBeenCalled();
  });

  it("recusa plano sob consulta: não é contratável por clique", async () => {
    vitrineDePlanos.mockResolvedValue([oferta({ contactSales: true })]);
    expect(await termosParaContratar("flex")).toBeNull();
  });

  it("recusa plano sem preço nenhum em vez de criar assinatura que nunca cobra", async () => {
    versaoVigente.mockResolvedValue(
      termos({
        condicoes: {
          estrategia: "FIXED",
          mensalidadeCents: 0,
          percentualBps: 0,
          tetoCents: 0,
        },
      }),
    );
    expect(await termosParaContratar("flex")).toBeNull();
  });

  it("vitrine em recuo não contrata: não há versão para amarrar", async () => {
    vitrineDePlanos.mockResolvedValue([oferta({ origem: "catalogo" })]);
    expect(await termosParaContratar("flex")).toBeNull();
    expect(versaoVigente).not.toHaveBeenCalled();
  });

  it("oferta no banco mas versão sumiu: recusa em vez de contratar sem preço", async () => {
    versaoVigente.mockResolvedValue(null);
    expect(await termosParaContratar("flex")).toBeNull();
  });
});

describe("termosParaContratarComRecuo", () => {
  it("prefere o banco quando ele responde", async () => {
    const c = await termosParaContratarComRecuo("flex");
    expect(c?.termos.planVersionId).toBe("pv_flex_1");
    expect(termosDoCatalogo).not.toHaveBeenCalled();
  });

  it("instalação sem catálogo no banco ainda contrata, sem versão", async () => {
    vitrineDePlanos.mockResolvedValue([
      oferta({
        id: "professional",
        origem: "catalogo",
        preco: {
          forma: "fixo",
          mensalidadeCents: 14_900,
          percentualBps: 0,
          tetoCents: 0,
        },
      }),
    ]);
    termosDoCatalogo.mockReturnValue(
      termos({
        planId: "professional",
        planVersionId: null,
        versao: null,
        origem: "catalogo",
        condicoes: {
          estrategia: "FIXED",
          mensalidadeCents: 14_900,
          percentualBps: 0,
          tetoCents: 0,
        },
      }),
    );
    const c = await termosParaContratarComRecuo("professional");
    expect(c?.termos.planVersionId).toBeNull();
    expect(c?.recorrenteCents).toBe(14_900);
    expect(c?.temParteVariavel).toBe(false);
    // Sem linha `Plan` garantida, a FK fica nula.
    expect(c?.planRefId).toBeNull();
  });

  it("não recua para plano de preço zero", async () => {
    vitrineDePlanos.mockResolvedValue([
      oferta({
        id: "starter",
        origem: "catalogo",
        preco: {
          forma: "gratis",
          mensalidadeCents: 0,
          percentualBps: 0,
          tetoCents: 0,
        },
      }),
    ]);
    expect(await termosParaContratarComRecuo("starter")).toBeNull();
  });

  it("plano que não existe em lugar nenhum devolve nulo", async () => {
    vitrineDePlanos.mockResolvedValue([]);
    expect(await termosParaContratarComRecuo("fantasma")).toBeNull();
  });
});
