import { vitrineDePlanos } from "@/lib/endurance/plan-showcase";

const BASE = process.env.APP_URL || "https://endurance.com.br";

/**
 * JSON-LD `SoftwareApplication` + `Offer` para o Google entender que o
 * ENDURANCE é um SaaS empresarial pago em BRL. Vai no <head> da landing
 * e da /precos via <script>. Não é exibido para o usuário.
 */
export async function SoftwareJsonLd() {
  // Mesma fonte da tabela de preços e da fatura. O JSON-LD é a oferta que o
  // Google indexa e mostra no resultado de busca: deixá-lo no catálogo
  // TypeScript faria o buscador anunciar um preço que o site não pratica
  // mais — e ninguém perceberia, porque nada no app renderiza isto.
  const planos = await vitrineDePlanos();
  const data = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "ENDURANCE",
    description:
      "ERP em nuvem com inteligência artificial para gestão financeira, vendas, estoque, compras, fiscal e marketing — feito para PMEs brasileiras.",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: BASE,
    inLanguage: "pt-BR",
    provider: {
      "@type": "Organization",
      name: "ENDURANCE",
      url: BASE,
    },
    // Só planos com mensalidade fixa e sem "fale com vendas". Um plano
    // híbrido anunciado como "R$ 149,90" num resultado de busca seria uma
    // oferta incompleta: o schema.org não tem como expressar "mais 0,5% do
    // faturamento", e metade do preço é pior que preço nenhum.
    offers: planos
      .filter(
        (p) => p.preco.forma === "fixo" && p.preco.mensalidadeCents > 0,
      )
      .map((p) => {
        const reais = p.preco.mensalidadeCents / 100;
        return {
          "@type": "Offer",
          name: p.name,
          price: reais,
          priceCurrency: "BRL",
          priceSpecification: {
            "@type": "UnitPriceSpecification",
            price: reais,
            priceCurrency: "BRL",
            unitText: "MES",
            billingIncrement: 1,
          },
          url: `${BASE}/precos`,
          availability: "https://schema.org/InStock",
        };
      }),
    aggregateRating: undefined, // ative quando tiver avaliações reais
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  );
}

export function OrganizationJsonLd() {
  const data = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "ENDURANCE",
    url: BASE,
    logo: `${BASE}/icon.png`,
    sameAs: [],
    contactPoint: [
      {
        "@type": "ContactPoint",
        contactType: "customer support",
        email: "suporte@endurance.app",
        areaServed: "BR",
        availableLanguage: ["Portuguese"],
      },
      {
        "@type": "ContactPoint",
        contactType: "data protection officer",
        email: "dpo@endurance.app",
        areaServed: "BR",
      },
    ],
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  );
}
