import "server-only";

/**
 * O que pode ser contratado, e sob quais termos — a ponte entre a vitrine e
 * a assinatura.
 *
 * Existe porque o caminho de contratação validava contra o catálogo
 * TypeScript (`planById`). Com a vitrine lendo o banco, o cliente escolheria
 * "Flex" e a action responderia "Plano indisponível para contratação" — os
 * dois catálogos discordando no pior momento possível, o do clique em
 * comprar.
 *
 * É também onde a assinatura passa a nascer AMARRADA à versão
 * (`planVersionId`). Sem isso o contrato nasce apontando para lugar nenhum e
 * a cobrança recai no catálogo TypeScript, onde Flex não existe — que é como
 * o portal do cliente dizia "Plano atual: Teste, grátis" para quem pagava
 * R$ 149,90 (D16).
 */

import { versaoVigente, type TermosComerciais } from "./plan-store";
import { vitrineDePlanos } from "./plan-showcase";

export interface TermosContratacao {
  termos: TermosComerciais;
  /**
   * Valor da assinatura RECORRENTE no gateway, em centavos. É só a parte
   * fixa.
   */
  recorrenteCents: number;
  /**
   * `true` quando o plano cobra percentual sobre o faturamento.
   *
   * A assinatura recorrente do gateway carrega um valor fixo e nada mais. A
   * parte variável existe, é calculada no fechamento e aparece na fatura do
   * cliente — mas **ainda não é cobrada automaticamente**: falta a etapa 1.9,
   * parada por credencial. Enquanto isso, contratar um plano híbrido cobra
   * só a mensalidade, e a diferença fica a receber.
   *
   * Está exposto aqui, e não escondido, para que nenhum caminho novo de
   * contratação possa ignorá-lo por descuido. Ver BLOCKERS B9.
   */
  temParteVariavel: boolean;
  /**
   * Valor para `Subscription.planRefId` — o id do `Plan`, ou nulo.
   *
   * Nulo quando os termos vieram do catálogo TypeScript: a linha `Plan`
   * pode não existir (em produção a tabela ainda nem existe, B1), e gravar
   * a FK violaria a restrição e derrubaria a contratação.
   */
  planRefId: string | null;
}

/**
 * Termos de um plano que o cliente escolheu, ou `null` se ele não pode ser
 * contratado sozinho.
 *
 * Valida contra a VITRINE, que é a oferta pública: um plano em `legacy`, em
 * `draft` ou marcado como "fale com vendas" não é contratável por clique,
 * mesmo que o id exista no banco. O id chega do cliente, então a checagem é
 * do servidor e não da tela.
 */
export async function termosParaContratar(
  planId: string,
): Promise<TermosContratacao | null> {
  const oferta = (await vitrineDePlanos()).find(
    (p) => p.id === planId && !p.contactSales,
  );
  if (!oferta) return null;

  // Recuo ao catálogo TypeScript: a vitrine mostra o plano antigo porque o
  // banco está vazio, e aí a contratação segue pelo caminho antigo — sem
  // versão para amarrar. Não se inventa uma.
  if (oferta.origem === "catalogo") return null;

  const termos = await versaoVigente(planId);
  if (!termos) return null;

  // Plano de R$ 0 sem percentual não é contratação, é teste. Deixar passar
  // criaria assinatura paga que nunca cobra nada.
  const semPreco =
    termos.condicoes.mensalidadeCents === 0 &&
    termos.condicoes.percentualBps === 0;
  if (semPreco) return null;

  return {
    termos,
    recorrenteCents:
      termos.condicoes.estrategia === "USAGE_BASED"
        ? 0
        : termos.condicoes.mensalidadeCents,
    temParteVariavel: termos.condicoes.percentualBps > 0,
    planRefId: termos.planId,
  };
}

/**
 * Mesma coisa, mas aceitando o caminho antigo (catálogo TypeScript).
 *
 * Usada onde a contratação precisa continuar funcionando mesmo num ambiente
 * cujo banco ainda não tem catálogo — instalação nova, teste automatizado,
 * ou a janela entre subir o código e rodar o seed. Devolve `planVersionId`
 * nulo nesses casos, e quem grava a assinatura precisa aceitar isso.
 */
export async function termosParaContratarComRecuo(
  planId: string,
): Promise<TermosContratacao | null> {
  const doBanco = await termosParaContratar(planId);
  if (doBanco) return doBanco;

  const oferta = (await vitrineDePlanos()).find(
    (p) => p.id === planId && !p.contactSales && p.origem === "catalogo",
  );
  if (!oferta || oferta.preco.mensalidadeCents === 0) return null;

  const { termosDoCatalogo } = await import("./plan-store");
  const termos = termosDoCatalogo(planId);
  if (!termos) return null;

  return {
    termos,
    recorrenteCents: termos.condicoes.mensalidadeCents,
    temParteVariavel: false,
    // Catálogo TypeScript: a linha `Plan` pode não existir.
    planRefId: null,
  };
}
