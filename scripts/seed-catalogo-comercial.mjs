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
import { CATALOGO } from "./catalogo-comercial.data.mjs";

const conferir = process.argv.includes("--conferir");
const prisma = new PrismaClient();

const brl = (c) => `R$ ${(c / 100).toFixed(2).replace(".", ",")}`;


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
