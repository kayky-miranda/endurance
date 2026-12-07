// Catálogo comercial semeado no banco — o DADO, separado do script.
//
// Vive em módulo próprio por um motivo só: `scripts/seed-catalogo-comercial.mjs`
// abre conexão com o banco no topo do arquivo, então importá-lo de um teste
// rodaria o seed. Com o dado aqui, `tests/unit/seed-catalogo.test.ts` consegue
// conferir as entradas legadas contra `lib/endurance/billing.ts` sem tocar em
// banco nenhum — e foi justamente essa conferência que faltou quando as três
// entradas legadas foram semeadas com o preço de assento errado.

// ─── Planos novos, conforme o direcionamento comercial aprovado ──────────────
//
// ⚠️ `aiCredits` dos três planos novos NÃO consta do direcionamento. Os valores
// abaixo são PROVISÓRIOS, ancorados nos planos legados de preço equivalente, e
// precisam de confirmação antes de qualquer venda. Estão marcados em `notes`.
export const CATALOGO = [
  {
    id: "flex",
    name: "Flex",
    rank: 10,
    description:
      "Mensalidade baixa com participação no faturamento, com teto. Para quem está começando.",
    estrategia: "HYBRID",
    mensalidadeCents: 14_990,
    percentualBps: 50,
    tetoCents: 59_990,
    seats: 3,
    extraSeatCents: 3_990,
    aiCredits: 150,
    fiscalDocs: 200,
    fiscalOverageCents: 25,
    adds: ["data.export"],
    highlights: [
      "R$ 149,90/mês + 0,5% do faturamento",
      "Teto de R$ 599,90 — acima disso não sobe",
      "200 documentos fiscais por mês",
      "3 usuários",
    ],
    notes:
      "Versão inicial do direcionamento comercial de 06/12/2026. Créditos de IA (150) provisórios: não constavam do direcionamento, ancorados no Professional.",
  },
  {
    id: "growth",
    name: "Growth",
    rank: 20,
    featured: true,
    description:
      "Mensalidade fixa, sem participação no faturamento. Previsibilidade de custo.",
    estrategia: "FIXED",
    mensalidadeCents: 39_990,
    percentualBps: 0,
    tetoCents: 0,
    seats: 5,
    extraSeatCents: 3_990,
    aiCredits: 500,
    fiscalDocs: 1_000,
    fiscalOverageCents: 25,
    adds: ["audit.log", "multi.location", "purchasing.workflow"],
    highlights: [
      "R$ 399,90/mês, sem percentual",
      "1.000 documentos fiscais por mês",
      "5 usuários",
      "Auditoria, multi-local e fluxo de compras",
    ],
    notes:
      "Versão inicial do direcionamento comercial de 06/12/2026. Créditos de IA (500) provisórios: não constavam do direcionamento.",
  },
  {
    id: "scale",
    name: "Scale",
    rank: 30,
    description: "Operação com várias unidades e volume alto de emissão.",
    estrategia: "FIXED",
    mensalidadeCents: 69_990,
    percentualBps: 0,
    tetoCents: 0,
    seats: 15,
    extraSeatCents: 2_990,
    aiCredits: 1_200,
    fiscalDocs: 2_000,
    fiscalOverageCents: 25,
    adds: ["api.access", "multi.company", "priority.processing"],
    highlights: [
      "R$ 699,90/mês",
      "2.000 documentos fiscais por mês",
      "15 usuários",
      "API, multiempresa e limites mais altos de IA",
    ],
    notes:
      "Versão inicial do direcionamento comercial de 06/12/2026. Créditos de IA (1.200) provisórios: não constavam do direcionamento.",
  },

  // ─── Planos legados ───────────────────────────────────────────────────────
  //
  // Entram como `legacy`: saem da vitrine, continuam no banco. Os números são
  // os mesmos de `lib/endurance/billing.ts`, para que um contrato antigo
  // migrado para o catálogo do banco não mude de preço nem de franquia.
  {
    id: "professional",
    name: "Professional",
    rank: 110,
    status: "legacy",
    description: "Plano legado. Mantido para contratos existentes.",
    estrategia: "FIXED",
    mensalidadeCents: 14_900,
    percentualBps: 0,
    tetoCents: 0,
    seats: 3,
    extraSeatCents: 4_500,
    aiCredits: 150,
    fiscalDocs: 300,
    fiscalOverageCents: 25,
    adds: ["data.export"],
    highlights: [],
    notes: "Espelho do catálogo TypeScript, congelado em 06/12/2026.",
  },
  {
    id: "business",
    name: "Business",
    rank: 120,
    status: "legacy",
    description: "Plano legado. Mantido para contratos existentes.",
    estrategia: "FIXED",
    mensalidadeCents: 34_900,
    percentualBps: 0,
    tetoCents: 0,
    seats: 10,
    extraSeatCents: 3_500,
    aiCredits: 800,
    fiscalDocs: 700,
    fiscalOverageCents: 25,
    adds: ["audit.log", "api.access", "multi.location", "purchasing.workflow"],
    highlights: [],
    notes: "Espelho do catálogo TypeScript, congelado em 06/12/2026.",
  },
  {
    id: "enterprise",
    name: "Enterprise",
    rank: 130,
    status: "legacy",
    contactSales: false,
    description: "Plano legado. Mantido para contratos existentes.",
    estrategia: "FIXED",
    mensalidadeCents: 89_900,
    percentualBps: 0,
    tetoCents: 0,
    seats: 30,
    extraSeatCents: 2_500,
    aiCredits: -1,
    fiscalDocs: 1_800,
    fiscalOverageCents: 25,
    adds: ["multi.company", "white.label", "priority.processing"],
    highlights: [],
    notes: "Espelho do catálogo TypeScript, congelado em 06/12/2026.",
  },
];
