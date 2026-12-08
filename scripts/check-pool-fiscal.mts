// Estado do pool global do fornecedor fiscal. Só lê.
//
// Uso: npx tsx --conditions=react-server --env-file=.env.staging.local scripts/check-pool-fiscal.mts
import { prisma } from "@/lib/db";
import {
  margemFiscal,
  millicentsParaCents,
  planosComExcedenteDeficitario,
  precoMinimoExcedenteCents,
  contratoVigente,
} from "@/lib/endurance/fiscal-supplier";
import { centsParaBRL } from "@/lib/endurance/billing-engine";

const agora = new Date();
const inicio = new Date(
  Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1),
);
const fim = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() + 1, 1));

const contrato = await contratoVigente();
if (!contrato) {
  console.log("Nenhum contrato de fornecedor cadastrado.");
  console.log("Rode: node --env-file=… scripts/seed-catalogo-comercial.mjs");
  await prisma.$disconnect();
  process.exit(0);
}

console.log(
  `\nContrato: ${contrato.provider} ${contrato.plano} ` +
    `[${contrato.contratado ? "ASSINADO" : "REFERÊNCIA"}]`,
);
console.log(
  `  ${centsParaBRL(contrato.mensalidadeCents)}/mês · ` +
    `${contrato.franquiaDocumentos} documentos inclusos · ` +
    `${millicentsParaCents(contrato.custoExcedenteMillicents)} centavos por excedente`,
);
if (contrato.notes) console.log(`  ${contrato.notes}`);

// Com contrato de referência o custo é PROJEÇÃO, não despesa incorrida. Sem
// esta marca a tabela lê como se já estivéssemos pagando R$ 572 por mês.
const rotulo = contrato.contratado ? "custo" : "custo projetado";

const m = await margemFiscal(inicio, fim);
if (!m) {
  console.log("sem dados");
  await prisma.$disconnect();
  process.exit(0);
}

const p = m.pool;
console.log(
  `\nMês corrente (${inicio.toISOString().slice(0, 10)} → ${fim
    .toISOString()
    .slice(0, 10)})`,
);
console.log(
  `  ${p.documentos} documentos reais em produção, em ${p.organizacoes} empresa(s)`,
);
console.log(
  `  pool: ${(p.consumo * 100).toFixed(1)}% consumido · saldo ${p.saldo}` +
    (p.alerta ? "  ⚠️ ACIMA DO LIMIAR DE ALERTA" : ""),
);
console.log(
  `  ${rotulo}: ${centsParaBRL(p.mensalidadeCents)} fixo` +
    (p.excedentes
      ? ` + ${centsParaBRL(p.excedenteCents)} de ${p.excedentes} excedentes`
      : "") +
    ` = ${centsParaBRL(p.custoTotalCents)}`,
);
console.log(
  `  receita de excedente faturada: ${centsParaBRL(m.receitaExcedenteCents)} ` +
    `(${m.documentosExcedentesCobrados} documentos cobrados)`,
);
console.log(
  `  resultado PARCIAL: ${centsParaBRL(m.resultadoParcialCents)}` +
    (m.resultadoParcialCents < 0 ? "  (negativo)" : ""),
);
for (const l of m.limitacoes) console.log(`    — ${l}`);

// Histórico: últimos 6 meses, para ver a tendência do pool.
console.log("\nÚltimos 6 meses");
for (let i = 5; i >= 0; i--) {
  const a = new Date(
    Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() - i, 1),
  );
  const b = new Date(
    Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() - i + 1, 1),
  );
  const mm = await margemFiscal(a, b);
  if (!mm) continue;
  console.log(
    `  ${a.toISOString().slice(0, 7)}: ${String(mm.pool.documentos).padStart(6)} docs · ` +
      `${rotulo} ${centsParaBRL(mm.pool.custoTotalCents).padStart(12)} · ` +
      `receita exced. ${centsParaBRL(mm.receitaExcedenteCents).padStart(10)}` +
      (mm.pool.alerta ? "  ⚠️" : ""),
  );
}

// Trava de configuração: nenhum plano vigente pode cobrar excedente abaixo do
// custo. Um reajuste no fornecedor torna deficitário um preço que era saudável,
// e nada no sistema avisaria.
const minimo = precoMinimoExcedenteCents(contrato.custoExcedenteMillicents);
const ruins = await planosComExcedenteDeficitario();
console.log(
  `\nTrava de preço (mínimo ${centsParaBRL(minimo)} por documento excedente)`,
);
if (ruins.length === 0) {
  console.log("  ✓ todos os planos vigentes cobram acima do mínimo");
} else {
  for (const r of ruins)
    console.log(
      `  ✗ ${r.planId} v${r.versao}: cobra ${centsParaBRL(r.cobradoCents)}, ` +
        `mínimo ${centsParaBRL(r.minimoCents)}`,
    );
}

await prisma.$disconnect();
process.exit(ruins.length === 0 ? 0 : 1);
