// Confere a medição de uso contra dados REAIS do banco apontado.
//
// Uso: npx tsx --conditions=react-server --env-file=.env.staging.local scripts/check-medicao.mts
//
// Só lê. Não grava nada, não cobra nada. Mede cada organização no ciclo
// corrente da assinatura, repete a soma por SQL cru e compara: se os dois
// caminhos divergirem, o erro está na conversão de Decimal e a fatura sairia
// errada.
import { prisma } from "@/lib/db";
import {
  baseParaCobranca,
  vendasElegiveis,
  vendasElegiveisDoCiclo,
} from "@/lib/endurance/usage-metering";
import { condicoesDaAssinatura, versaoVigente } from "@/lib/endurance/plan-store";
import { montarFatura, centsParaBRL } from "@/lib/endurance/billing-engine";
// Qualificar o schema é OBRIGATÓRIO em SQL cru: o ?schema= da URL vale para o
// Prisma Client, não para o search_path da sessão no pooler. Sem o T(), este
// verificador leu "public"."Sale" — uma tabela vazia — e deu "confere" entre
// dois zeros. Ver lib/endurance/sql.ts.
import { T } from "@/lib/endurance/sql";

const orgs = await prisma.organization.findMany({
  select: { id: true, slug: true, name: true },
  orderBy: { createdAt: "asc" },
});

let divergencias = 0;

for (const org of orgs) {
  const sub = await prisma.subscription.findUnique({
    where: { organizationId: org.id },
    select: {
      plan: true,
      planVersionId: true,
      status: true,
      currentPeriodStart: true,
      currentPeriodEnd: true,
    },
  });

  console.log(`\n── ${org.name} (${org.slug})`);
  if (!sub) {
    console.log("   sem assinatura — nada a medir");
    continue;
  }

  const m = await vendasElegiveisDoCiclo(org.id);
  if (!m) {
    console.log("   medição devolveu nulo");
    continue;
  }

  console.log(
    `   ciclo ${m.inicio.toISOString().slice(0, 10)} → ${m.fim
      .toISOString()
      .slice(0, 10)}  [${sub.status}] plano ${sub.plan}`,
  );
  console.log(
    `   ${m.vendas} vendas = ${centsParaBRL(m.brutoCents)}` +
      (m.cancelamentos
        ? `  −${m.cancelamentos} canceladas = ${centsParaBRL(m.canceladoCents)}`
        : "") +
      `  → líquido ${centsParaBRL(m.liquidoCents)}`,
  );

  // Segundo caminho: a mesma soma, por SQL, sem passar pelo agregador do
  // Prisma nem pela conversão de Decimal.
  const cru = await prisma.$queryRaw<{ cents: bigint | null }[]>`
    SELECT CAST(ROUND(COALESCE(SUM(total), 0) * 100) AS BIGINT) AS cents
    FROM ${T("Sale")}
    WHERE "organizationId" = ${org.id}
      AND "createdAt" >= ${m.inicio}
      AND "createdAt" < ${m.fim}
  `;
  const esperado = Number(cru[0]?.cents ?? 0);
  if (esperado !== m.brutoCents) {
    divergencias++;
    console.log(
      `   ✗ DIVERGÊNCIA: SQL diz ${esperado} centavos, medição diz ${m.brutoCents}`,
    );
  } else {
    console.log(`   ✓ confere com a soma por SQL (${esperado} centavos)`);
  }

  // Fatura simulada do ciclo, só para ver o número de ponta a ponta.
  const termos = await condicoesDaAssinatura(sub);
  if (termos) {
    const f = montarFatura({
      condicoes: termos.condicoes,
      vendasElegiveisCents: baseParaCobranca(m),
    });
    console.log(
      `   fatura simulada (${termos.origem}, ${termos.condicoes.estrategia}): ` +
        `${centsParaBRL(f.assinatura.fixoCents)} fixo` +
        (f.assinatura.variavelCents
          ? ` + ${centsParaBRL(f.assinatura.variavelCents)} variável`
          : "") +
        (f.assinatura.tetoAplicado ? " [teto aplicado]" : "") +
        ` = ${centsParaBRL(f.totalCents)}`,
    );
  }
}

// O ciclo pode estar vazio em banco de teste; mede também o histórico inteiro,
// que é onde há dado de verdade.
console.log("\n── Histórico completo (todas as organizações)");
for (const org of orgs) {
  const tudo = await vendasElegiveis(
    org.id,
    new Date("2000-01-01"),
    new Date("2100-01-01"),
  );
  if (tudo.vendas === 0 && tudo.cancelamentos === 0) continue;
  const cruTudo = await prisma.$queryRaw<{ cents: bigint | null }[]>`
    SELECT CAST(ROUND(COALESCE(SUM(total), 0) * 100) AS BIGINT) AS cents
    FROM ${T("Sale")} WHERE "organizationId" = ${org.id}
  `;
  const espTudo = Number(cruTudo[0]?.cents ?? 0);
  const ok = espTudo === tudo.brutoCents;
  if (!ok) divergencias++;
  console.log(
    `   ${ok ? "✓" : "✗"} ${org.slug}: ${tudo.vendas} vendas = ${centsParaBRL(tudo.brutoCents)}` +
      (tudo.cancelamentos
        ? `  −${centsParaBRL(tudo.canceladoCents)} canceladas`
        : "") +
      `  → ${centsParaBRL(tudo.liquidoCents)}` +
      (ok ? "" : `  (SQL: ${espTudo} centavos)`),
  );

  // Prova de ponta a ponta do híbrido: as condições do Flex saem do BANCO.
  const flex = await versaoVigente("flex");
  if (flex) {
    const f = montarFatura({
      condicoes: flex.condicoes,
      vendasElegiveisCents: baseParaCobranca(tudo),
    });
    console.log(
      `     se estivesse no Flex (v${flex.versao}, do banco): ` +
        `${centsParaBRL(f.assinatura.fixoCents)} + ${centsParaBRL(f.assinatura.variavelCents)} ` +
        `= ${centsParaBRL(f.totalCents)}`,
    );
  }
}

console.log(
  divergencias === 0
    ? "\n✓ nenhuma divergência entre a medição e a soma por SQL"
    : `\n✗ ${divergencias} divergência(s)`,
);
await prisma.$disconnect();
process.exit(divergencias === 0 ? 0 : 1);
