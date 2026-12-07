/**
 * O preço em palavras — puro, sem banco, usado no servidor e no cliente.
 *
 * Mora separado de `plan-showcase` (que é `server-only`) porque o comparativo
 * dentro do app é componente de cliente. A mesma função escreve o preço na
 * landing, no onboarding e no app: três textos diferentes para o mesmo plano
 * é como o cliente descobre o valor real só na fatura.
 */

import type { PrecoVitrine } from "./plan-showcase-types";

export type { PrecoVitrine, FormaDePreco, PlanoVitrine } from "./plan-showcase-types";

const BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

/** Centavos em reais, para exibição. */
export function brl(cents: number): string {
  return BRL.format(cents / 100);
}

export interface PrecoEmTexto {
  /** O número grande do card. */
  principal: string;
  /** Sufixo do número grande ("/mês", "por 7 dias"). Vazio quando não cabe. */
  sufixo: string;
  /**
   * A parte variável, quando existe: "+ 0,5% do faturamento".
   * Nulo em plano fixo — e não string vazia, para a tela poder omitir o
   * elemento inteiro em vez de renderizar um espaço.
   */
  variavel: string | null;
  /** "até R$ 599,90/mês" quando há teto. Nulo quando não há. */
  teto: string | null;
}

/**
 * Escreve o preço de um plano.
 *
 * O percentual aparece SEMPRE que existe, junto do valor fixo — nunca
 * escondido em letra miúda ou numa nota de rodapé. É a diferença entre uma
 * oferta e uma pegadinha: quem lê "R$ 149,90/mês" e é cobrado R$ 249,90
 * porque vendeu R$ 20.000 tem razão em reclamar.
 *
 * E o teto acompanha o percentual, porque é a garantia que torna o percentual
 * aceitável — sem ele, o cliente não sabe qual é o pior caso.
 */
export function precoEmTexto(p: PrecoVitrine): PrecoEmTexto {
  const percentual = () =>
    `+ ${(p.percentualBps / 100)
      .toFixed(2)
      .replace(/\.?0+$/, "")
      .replace(".", ",")}% do faturamento`;

  switch (p.forma) {
    case "sob-consulta":
      return {
        principal: "Sob consulta",
        sufixo: "",
        variavel: null,
        teto: null,
      };
    case "gratis":
      return {
        principal: "Grátis",
        sufixo: "por 7 dias",
        variavel: null,
        teto: null,
      };
    case "uso":
      return {
        principal: percentual().replace("+ ", ""),
        sufixo: "",
        variavel: null,
        teto: p.tetoCents > 0 ? `até ${brl(p.tetoCents)}/mês` : null,
      };
    case "hibrido":
      return {
        principal: brl(p.mensalidadeCents),
        sufixo: "/mês",
        variavel: percentual(),
        teto: p.tetoCents > 0 ? `até ${brl(p.tetoCents)}/mês` : null,
      };
    default:
      return {
        principal: brl(p.mensalidadeCents),
        sufixo: "/mês",
        variavel: null,
        teto: null,
      };
  }
}

/** "Até 3 usuários" / "Usuários ilimitados". */
export function usuariosEmTexto(seats: number): string {
  return seats === 0 ? "Usuários ilimitados" : `Até ${seats} usuários`;
}

/** "200 documentos fiscais" / "Documentos fiscais ilimitados". */
export function documentosEmTexto(fiscalDocs: number): string {
  return fiscalDocs === -1
    ? "Documentos fiscais ilimitados"
    : `${fiscalDocs.toLocaleString("pt-BR")} documentos fiscais`;
}
