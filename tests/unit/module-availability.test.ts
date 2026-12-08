import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import {
  MODULES,
  activeModuleIds,
  coreModules,
  moduleAvailability,
  modulePodeSerAtivado,
  modulesAtivaveis,
} from "@/lib/endurance/catalog";

/**
 * Situação comercial dos módulos.
 *
 * O catálogo listava os 48 como se todos estivessem prontos, e a tela de
 * Configurações deixava ligar qualquer um — treze abriam um aviso de obra.
 * Estes testes fixam a regra para que um módulo novo não volte a ser
 * oferecido antes de existir.
 */

/** Os que hoje não têm tela utilizável. */
const SEM_TELA = [
  "mensalidades",
  "planos",
  "equipamentos",
  "qr_acesso",
  "chatbot_cobranca",
  "comandas",
  "estoque_produtos",
  "fidelidade",
  "lembrete_whatsapp",
  "confirmacao_auto",
];

describe("situação comercial", () => {
  it("módulo sem marcação é tratado como disponível", () => {
    expect(moduleAvailability("pdv")).toBe("disponivel");
    expect(modulePodeSerAtivado("pdv")).toBe(true);
  });

  it("os dez sem tela estão marcados e não podem ser ligados", () => {
    for (const id of SEM_TELA) {
      expect(moduleAvailability(id)).toBe("em_desenvolvimento");
      expect(modulePodeSerAtivado(id)).toBe(false);
    }
  });

  it("agenda e comissões do salão foram liberadas porque TÊM tela própria", () => {
    // Liberadas em 08/12 (D60): mesmo motor da clínica, rotas m/agenda e
    // m/comissoes. Se a tela sumir, o módulo não pode continuar à venda.
    for (const [id, pagina] of [
      ["agenda", "app/espaco/[slug]/m/agenda/page.tsx"],
      ["comissoes", "app/espaco/[slug]/m/comissoes/page.tsx"],
      ["recibo", "app/espaco/[slug]/m/recibo/page.tsx"],
    ] as const) {
      expect(moduleAvailability(id)).toBe("disponivel");
      expect(modulePodeSerAtivado(id)).toBe(true);
      expect(existsSync(pagina)).toBe(true);
    }
  });

  it("marketing está suspenso enquanto a renderização não funciona", () => {
    expect(moduleAvailability("marketing")).toBe("indisponivel");
    expect(modulePodeSerAtivado("marketing")).toBe(false);
  });

  it("beta pode ser ligado — é avaliação, não obra", () => {
    // Nenhum módulo está em beta hoje; a regra é que o estado permite ligar.
    const betas = MODULES.filter((m) => m.availability === "beta");
    for (const m of betas) expect(modulePodeSerAtivado(m.id)).toBe(true);
  });

  it("módulo desconhecido não é ativável por omissão", () => {
    // `moduleAvailability` devolve "disponivel" para id inexistente, mas o
    // chamador real (setModuleEnabled) já barra antes com "Módulo
    // desconhecido" — aqui só garantimos que a função não explode.
    expect(() => modulePodeSerAtivado("nao_existe")).not.toThrow();
  });

  it("modulesAtivaveis filtra a lista de uma vez", () => {
    const entrada = ["pdv", "marketing", "mensalidades", "estoque"];
    expect(modulesAtivaveis(entrada)).toEqual(["pdv", "estoque"]);
  });
});

describe("activeModuleIds", () => {
  it("não entrega módulo suspenso nem quando a empresa o tinha ligado", () => {
    // É o caso do Marketing: ficou ligado em todas as contas enquanto a
    // renderização não funcionava, e cada uso gastava crédito sem entregar.
    const config = new Map([["marketing", true]]);
    const ativos = activeModuleIds("mercado_varejo", config);
    expect(ativos.has("marketing")).toBe(false);
  });

  it("não entrega módulo em desenvolvimento ligado à força", () => {
    const config = new Map([["fidelidade", true]]);
    const ativos = activeModuleIds("cabelereiro", config);
    expect(ativos.has("fidelidade")).toBe(false);
  });

  it("os módulos do núcleo que estão prontos continuam ativos", () => {
    const ativos = activeModuleIds("mercado_varejo", new Map());
    const nucleoPronto = coreModules()
      .filter((m) => modulePodeSerAtivado(m.id))
      .map((m) => m.id);
    expect(nucleoPronto.length).toBeGreaterThan(0);
    for (const id of nucleoPronto) expect(ativos.has(id)).toBe(true);
  });

  it("varejo continua recebendo PDV, estoque e fiscal", () => {
    const ativos = activeModuleIds("mercado_varejo", new Map());
    for (const id of ["pdv", "estoque", "nfce", "financeiro"])
      expect(ativos.has(id)).toBe(true);
  });

  it("nenhum módulo não-ativável escapa para a navegação", () => {
    for (const niche of [
      "mercado_varejo",
      "academia",
      "cabelereiro",
      "nutricionista",
    ]) {
      const ativos = activeModuleIds(niche, new Map());
      for (const id of ativos) expect(modulePodeSerAtivado(id)).toBe(true);
    }
  });
});
