// Semeia o catálogo comercial versionado (Plan + PlanVersion).
//
// Uso:  node --env-file=.env.staging.local scripts/seed-catalogo-comercial.mjs
//       node --env-file=.env.staging.local scripts/seed-catalogo-comercial.mjs --conferir
//
// IDEMPOTENTE E NÃO DESTRUTIVO, por regra do escopo ("não alterar contratos
// existentes retroativamente"):
//
//   - cria o plano se não existir; atualiza apenas rótulo, ordem e status
//   - cria a VERSÃO 1 se o plano não tiver nenhuma; nunca edita versão existente
//   - não toca em nenhuma Subscription
//
// Reajuste de preço NÃO se faz por este script: cria-se a versão seguinte, com
// `effectiveTo` na anterior. Editar uma versão vigente mudaria o preço de quem
// já assinou, que é exatamente o que o versionamento existe para impedir.
import { PrismaClient } from "@prisma/client";

const conferir = process.argv.includes("--conferir");
const prisma = new PrismaClient();

const brl = (c) => `R$ ${(c / 100).toFixed(2).replace(".", ",")}`;

// ─── Planos novos, conforme o direcionamento comercial aprovado ──────────────
//
// ⚠️ `aiCredits` dos três planos novos NÃO consta do direcionamento. Os valores
// abaixo são PROVISÓRIOS, ancorados nos planos legados de preço equivalente, e
// precisam de confirmação antes de qualquer venda. Estão marcados em `notes`.
const CATALOGO = [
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
    extraSeatCents: 3_900,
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
    extraSeatCents: 3_900,
    aiCredits: 800,
    fiscalDocs: 700,
    fiscalOverageCents: 25,
    adds: ["audit.log", "multi.location", "purchasing.workflow"],
    highlights: [],
    notes: "Espelho do catálogo TypeScript, congelado em 06/12/2026.",
  },
  {
    id: "enterprise",
    name: "Enterprise",
    rank: 130,
    status: "legacy",
    contactSales: true,
    description: "Plano legado. Mantido para contratos existentes.",
    estrategia: "FIXED",
    mensalidadeCents: 89_900,
    percentualBps: 0,
    tetoCents: 0,
    seats: 30,
    extraSeatCents: null,
    aiCredits: -1,
    fiscalDocs: 1_800,
    fiscalOverageCents: 25,
    adds: ["api.access", "multi.company", "white.label", "priority.processing"],
    highlights: [],
    notes: "Espelho do catálogo TypeScript, congelado em 06/12/2026.",
  },
];

// ─── Contrato do fornecedor fiscal ──────────────────────────────────────────
//
// É o NOSSO custo, e a franquia dele é compartilhada por todos os clientes — ao
// contrário da franquia do plano, que é individual. Ver fiscal-supplier.ts.
//
// `contratado: false` porque estes números vêm da tabela PÚBLICA do Focus NFe,
// não de um contrato assinado: o plano ainda não foi contratado (BLOCKERS B2).
// Servem para projetar margem, não para conciliar fatura.
const FORNECEDOR = {
  provider: "focusnfe",
  plano: "Growth",
  mensalidadeCents: 57_200, // R$ 572,00
  franquiaDocumentos: 4_000,
  custoExcedenteMillicents: 12_500, // R$ 0,125 por documento
  contratado: false,
  notes:
    "Tabela pública do Focus NFe, plano Growth, consultada em 06/12/2026. " +
    "NÃO é contrato assinado — ao contratar, criar linha nova com contratado=true.",
};

// Trava de segurança: o excedente cobrado do cliente tem de pagar o custo do
// documento no fornecedor, com folga. Semear abaixo disso faria cada nota
// emitida dar prejuízo — e nada no sistema avisaria.
const custoDocCents = FORNECEDOR.custoExcedenteMillicents / 1000;
const minimoCents = Math.ceil(custoDocCents * 2);
for (const p of CATALOGO) {
  if (p.fiscalOverageCents < minimoCents) {
    console.error(
      `✗ ${p.id}: excedente ${brl(p.fiscalOverageCents)} abaixo do mínimo ` +
        `${brl(minimoCents)} (custo ${custoDocCents} centavos por documento).`,
    );
    process.exit(1);
  }
}

if (conferir) {
  const planos = await prisma.plan.findMany({
    orderBy: { rank: "asc" },
    include: { versions: { orderBy: { version: "asc" } } },
  });
  if (planos.length === 0) {
    console.log("Catálogo vazio no banco — o fallback TypeScript está em uso.");
  }
  for (const p of planos) {
    console.log(`\n${p.name} (${p.id})  [${p.status}]  rank ${p.rank}`);
    for (const v of p.versions) {
      console.log(
        `  v${v.version}  ${v.estrategia}  ${brl(v.mensalidadeCents)}` +
          (v.percentualBps ? ` + ${v.percentualBps / 100}%` : "") +
          (v.tetoCents ? ` teto ${brl(v.tetoCents)}` : "") +
          `  ${v.seats} usuários  ${v.fiscalDocs} docs  ${v.aiCredits} créditos` +
          (v.effectiveTo ? `  (encerrada ${v.effectiveTo.toISOString().slice(0, 10)})` : "  (vigente)"),
      );
    }
  }
  const contratos = await prisma.subscription.count({
    where: { planVersionId: { not: null } },
  });
  const total = await prisma.subscription.count();
  console.log(
    `\n${contratos} de ${total} assinaturas apontam para uma versão; as outras leem o catálogo TypeScript.`,
  );
  await prisma.$disconnect();
  process.exit(0);
}

let criados = 0;
let versoes = 0;
let intactos = 0;

for (const p of CATALOGO) {
  const dados = {
    name: p.name,
    description: p.description,
    rank: p.rank,
    featured: p.featured ?? false,
    contactSales: p.contactSales ?? false,
    status: p.status ?? "active",
  };
  const existia = await prisma.plan.findUnique({ where: { id: p.id } });
  await prisma.plan.upsert({
    where: { id: p.id },
    update: dados,
    create: { id: p.id, ...dados },
  });
  if (!existia) criados++;

  const jaTem = await prisma.planVersion.count({ where: { planId: p.id } });
  if (jaTem > 0) {
    intactos++;
    continue;
  }

  await prisma.planVersion.create({
    data: {
      planId: p.id,
      version: 1,
      estrategia: p.estrategia,
      mensalidadeCents: p.mensalidadeCents,
      percentualBps: p.percentualBps,
      tetoCents: p.tetoCents,
      seats: p.seats,
      extraSeatCents: p.extraSeatCents,
      aiCredits: p.aiCredits,
      fiscalDocs: p.fiscalDocs,
      fiscalOverageCents: p.fiscalOverageCents,
      adds: p.adds,
      highlights: p.highlights,
      notes: p.notes,
    },
  });
  versoes++;
}

// Contrato do fornecedor: cria se não houver NENHUM vigente para o provedor.
// Nunca sobrescreve — um contrato assinado não deve ser substituído por linha
// de referência, e trocar condições de fornecedor é criar linha nova com
// `vigenteAte` na anterior.
const vigente = await prisma.fiscalSupplierContract.findFirst({
  where: { provider: FORNECEDOR.provider, vigenteAte: null },
});
if (vigente) {
  console.log(
    `Contrato do fornecedor já cadastrado (${vigente.plano}, ` +
      `${vigente.contratado ? "assinado" : "referência"}) — intacto.`,
  );
} else {
  await prisma.fiscalSupplierContract.create({ data: FORNECEDOR });
  console.log(
    `Contrato do fornecedor semeado: ${FORNECEDOR.provider} ${FORNECEDOR.plano}, ` +
      `${brl(FORNECEDOR.mensalidadeCents)}, ${FORNECEDOR.franquiaDocumentos} docs, ` +
      `${FORNECEDOR.custoExcedenteMillicents / 1000} centavos por excedente ` +
      `(referência, não assinado).`,
  );
}

console.log(
  `Catálogo semeado: ${criados} planos criados, ${versoes} versões criadas, ` +
    `${intactos} planos já versionados e deixados intactos.`,
);
console.log("Nenhuma assinatura foi alterada.");
await prisma.$disconnect();
