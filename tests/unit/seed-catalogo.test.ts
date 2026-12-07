import { describe, it, expect } from "vitest";

// O catálogo vive em .mjs porque o seed abre conexão no topo do arquivo; ler
// o dado de lá é o que permite conferir sem tocar em banco.
import { CATALOGO } from "../../scripts/catalogo-comercial.data.mjs";
import {
  PLAN_CATALOG,
  type PlanDef,
  type PlanId,
} from "@/lib/endurance/billing";
import { FISCAL_OVERAGE_PADRAO_CENTS } from "@/lib/endurance/plan-store";

/**
 * O seed do catálogo contra o catálogo TypeScript.
 *
 * As três entradas LEGADAS do seed (Professional, Business, Enterprise) se
 * declaram "espelho do catálogo TypeScript". Não eram: foram semeadas com
 * R$ 39,00 de assento adicional nos dois primeiros e `null` no terceiro,
 * enquanto o contrato publicado diz R$ 45,00, R$ 35,00 e R$ 25,00 — e o
 * Business tinha perdido `api.access`, que é bullet anunciado ("API e
 * integrações").
 *
 * Ninguém foi cobrado errado, porque essas assinaturas resolviam pelo catálogo
 * TypeScript. Mas o banco passou a contradizer o contrato, o painel passou a
 * exibir termos errados, e FIXAR a assinatura na versão — que é o que torna o
 * preço imune a mudança de catálogo — ficou impossível: fixar teria
 * reprecificado um contrato existente pelas costas do cliente.
 *
 * Um espelho só é espelho se alguém comparar os dois lados. É o que este
 * arquivo faz, campo a campo, para que a próxima divergência pare aqui e não
 * no banco de produção.
 */

type Entrada = {
  id: string;
  name: string;
  status: string;
  contactSales?: boolean;
  estrategia: string;
  mensalidadeCents: number;
  percentualBps: number;
  tetoCents: number;
  seats: number;
  extraSeatCents: number | null;
  aiCredits: number;
  fiscalDocs: number;
  fiscalOverageCents: number;
  adds: string[];
};

const entradas = CATALOGO as Entrada[];
const legadas = entradas.filter((p) => p.status === "legacy");

function doCatalogo(id: string): PlanDef {
  const p = PLAN_CATALOG.find((x) => x.id === (id as PlanId));
  if (!p) throw new Error(`plano ${id} não existe em PLAN_CATALOG`);
  return p;
}

describe("entradas legadas espelham o catálogo TypeScript", () => {
  it("cobre os três planos legados, e só eles", () => {
    expect(legadas.map((p) => p.id).sort()).toEqual([
      "business",
      "enterprise",
      "professional",
    ]);
  });

  it.each(["professional", "business", "enterprise"])(
    "%s: todo termo comercial bate com PLAN_CATALOG",
    (id) => {
      const seed = legadas.find((p) => p.id === id)!;
      const ts = doCatalogo(id);

      // Dinheiro: o seed guarda centavos, o catálogo guarda reais.
      expect(seed.mensalidadeCents).toBe((ts.priceMonthly ?? 0) * 100);
      expect(seed.extraSeatCents).toBe(
        ts.extraSeatPrice == null ? null : ts.extraSeatPrice * 100,
      );

      // Franquias e capacidades.
      expect(seed.seats).toBe(ts.seats);
      expect(seed.aiCredits).toBe(ts.aiCredits);
      expect(seed.fiscalDocs).toBe(ts.fiscalDocs);
      expect(seed.adds).toEqual(ts.adds);

      // Rótulo e via de contratação.
      expect(seed.name).toBe(ts.name);
      expect(seed.contactSales ?? false).toBe(ts.contactSales);

      // O catálogo TypeScript não tem estratégia nem excedente fiscal: o
      // fallback de `plan-store` os deriva. O espelho tem de derivar igual.
      expect(seed.estrategia).toBe("FIXED");
      expect(seed.percentualBps).toBe(0);
      expect(seed.tetoCents).toBe(0);
      expect(seed.fiscalOverageCents).toBe(FISCAL_OVERAGE_PADRAO_CENTS);
    },
  );

  it("o assento adicional é o mesmo número que o bullet anuncia ao cliente", () => {
    // A feature list é o que o cliente leu antes de assinar. Se o número do
    // bullet e o do banco divergirem, um dos dois está cobrando errado — e o
    // bullet é o que tem valor contratual.
    for (const id of ["professional", "business", "enterprise"]) {
      const seed = legadas.find((p) => p.id === id)!;
      const ts = doCatalogo(id);
      if (seed.extraSeatCents == null) continue;
      const reais = seed.extraSeatCents / 100;
      const anuncio = ts.features.find((f) => /usuário extra/.test(f));
      expect(anuncio, `${id} não anuncia assento extra`).toBeDefined();
      expect(anuncio).toContain("R$" + reais);
    }
  });
});

describe("planos novos", () => {
  it("não são espelho de nada — não devem existir no catálogo TypeScript", () => {
    // Flex/Growth/Scale são desenho novo, não migração. Se um deles aparecer em
    // PLAN_CATALOG, há duas verdades sobre o mesmo preço.
    const novos = entradas.filter((p) => p.status !== "legacy");
    expect(novos.map((p) => p.id).sort()).toEqual(["flex", "growth", "scale"]);
    for (const n of novos) {
      expect(PLAN_CATALOG.some((p) => p.id === (n.id as PlanId))).toBe(false);
    }
  });

  it("todo excedente fiscal fica acima de zero e o teto respeita a mensalidade", () => {
    for (const p of entradas) {
      expect(p.fiscalOverageCents).toBeGreaterThan(0);
      if (p.estrategia === "HYBRID") {
        expect(p.percentualBps).toBeGreaterThan(0);
        expect(p.tetoCents).toBeGreaterThan(p.mensalidadeCents);
      } else {
        expect(p.percentualBps).toBe(0);
        expect(p.tetoCents).toBe(0);
      }
    }
  });
});
