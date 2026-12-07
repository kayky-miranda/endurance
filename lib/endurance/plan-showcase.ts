import "server-only";

/**
 * A vitrine de planos — o que o público vê antes de assinar.
 *
 * Existe porque até aqui /precos, o JSON-LD, o onboarding e o comparativo
 * dentro do app liam o catálogo TypeScript, enquanto a COBRANÇA já rodava
 * pelo banco. O cliente via "Professional, R$ 149,00", assinava, e era
 * faturado em Flex a R$ 149,90 + 0,5% do faturamento. Dois catálogos, um só
 * cliente — e a vitrine é a parte com valor jurídico, porque é a oferta.
 *
 * Fonte única: `planosPublicados()`, o mesmo banco que precifica a fatura.
 *
 * ── Sobre o recuo para o catálogo TypeScript
 *
 * Se o banco não tiver nenhum plano publicado COM versão vigente, a vitrine
 * cai no catálogo TypeScript em vez de renderizar vazio. Página de preços em
 * branco é pior que página desatualizada: a primeira perde o visitante, a
 * segunda ainda converte. O recuo é visível em `origem` para quem quiser
 * alertar — não é silencioso.
 *
 * Plano publicado SEM versão vigente é excluído, não recuado: um card sem
 * preço é uma oferta sem preço.
 *
 * O recuo cobre também o banco INDISPONÍVEL, não só o vazio. Hoje isso é
 * concreto: as migrações do catálogo comercial ainda não foram aplicadas em
 * produção (B1), então `Plan` não existe lá e a consulta estoura. A landing
 * e o `/precos` não podem cair por causa disso — e o build do Next, que
 * pré-renderiza a home, caía.
 */

import { planosPublicados } from "./plan-store";
import { logger } from "@/lib/logger";
import { reaisParaCents } from "./billing-engine";
import { PLAN_CATALOG, type PlanFeature } from "./billing";
import type {
  FormaDePreco,
  PlanoVitrine,
} from "./plan-showcase-types";

export type {
  FormaDePreco,
  PrecoVitrine,
  PlanoVitrine,
} from "./plan-showcase-types";

function formaDoPreco(
  estrategia: string,
  mensalidadeCents: number,
  percentualBps: number,
  contactSales: boolean,
): FormaDePreco {
  if (contactSales) return "sob-consulta";
  if (estrategia === "USAGE_BASED") return "uso";
  if (estrategia === "HYBRID" && percentualBps > 0) return "hibrido";
  if (mensalidadeCents === 0) return "gratis";
  return "fixo";
}

/**
 * Planos à venda hoje, na ordem de exibição.
 *
 * Não recebe nem aceita filtro por organização: é a oferta pública, igual
 * para todo visitante. Preço personalizado por cliente seria outra coisa, e
 * teria de passar por versão de plano, não por um parâmetro aqui.
 */
export async function vitrineDePlanos(): Promise<PlanoVitrine[]> {
  let planos: Awaited<ReturnType<typeof planosPublicados>>;
  try {
    planos = await planosPublicados();
  } catch (e) {
    // Nível WARN e não EXCEPTION: num ambiente sem o catálogo aplicado isto
    // é o estado esperado, e tratá-lo como falha encheria o alerta de ruído
    // justamente enquanto a migração não roda.
    logger.warn("Vitrine: catálogo do banco indisponível, usando o catálogo TypeScript", {
      erro: e instanceof Error ? e.message : String(e),
    });
    return vitrineDoCatalogo();
  }

  const doBanco: PlanoVitrine[] = planos
    .filter((p) => p.versions.length > 0)
    .map((p) => {
      const v = p.versions[0];
      return {
        id: p.id,
        name: p.name,
        description: p.description,
        featured: p.featured,
        contactSales: p.contactSales,
        planVersionId: v.id,
        versao: v.version,
        preco: {
          forma: formaDoPreco(
            v.estrategia,
            v.mensalidadeCents,
            v.percentualBps,
            p.contactSales,
          ),
          mensalidadeCents: v.mensalidadeCents,
          percentualBps: v.percentualBps,
          tetoCents: v.tetoCents,
        },
        seats: v.seats,
        extraSeatCents: v.extraSeatCents,
        aiCredits: v.aiCredits,
        fiscalDocs: v.fiscalDocs,
        fiscalOverageCents: v.fiscalOverageCents,
        destaques: v.highlights,
        adds: v.adds as PlanFeature[],
        origem: "banco",
      };
    });

  if (doBanco.length > 0) return doBanco;
  return vitrineDoCatalogo();
}

/**
 * Recuo: o catálogo TypeScript no formato da vitrine.
 *
 * Exportado para teste e para quem precisar comparar as duas fontes. O
 * "Teste" (starter) fica de fora: sete dias grátis são uma condição do plano
 * escolhido, não um plano — oferecê-lo como card faz o cliente escolher e
 * depois descobrir que precisa escolher de novo.
 */
export function vitrineDoCatalogo(): PlanoVitrine[] {
  return PLAN_CATALOG.filter((p) => p.id !== "starter").map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    featured: p.featured,
    contactSales: p.contactSales,
    planVersionId: null,
    versao: null,
    preco: {
      forma: formaDoPreco(
        "FIXED",
        reaisParaCents(p.priceMonthly ?? 0),
        0,
        p.contactSales,
      ),
      mensalidadeCents: reaisParaCents(p.priceMonthly ?? 0),
      percentualBps: 0,
      tetoCents: 0,
    },
    seats: p.seats,
    extraSeatCents:
      p.extraSeatPrice == null ? null : reaisParaCents(p.extraSeatPrice),
    aiCredits: p.aiCredits,
    fiscalDocs: p.fiscalDocs,
    fiscalOverageCents: 25,
    destaques: p.features,
    adds: p.adds,
    origem: "catalogo",
  }));
}

/** Planos que o cliente consegue contratar sozinho, sem falar com vendas. */
export async function planosAutoContrataveis(): Promise<PlanoVitrine[]> {
  return (await vitrineDePlanos()).filter(
    (p) => !p.contactSales && p.preco.forma !== "sob-consulta",
  );
}
