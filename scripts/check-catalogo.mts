// Pré-voo do catálogo comercial, contra o banco apontado.
//
// Uso: npx tsx --conditions=react-server --env-file=.env.staging.local scripts/check-catalogo.mts
//
// SOMENTE LEITURA: não cria plano, não emite fatura, não cobra, não altera
// assinatura. Pode rodar contra produção sem risco — e é para isso que
// existe, como conferência antes e depois de aplicar as migrações do
// catálogo lá (B1).
//
// Responde, em ordem de gravidade:
//
//   1. A vitrine tem o que vender, e veio do banco?
//   2. Algum plano publicado está sem preço?
//   3. Algum excedente fiscal está abaixo do custo do fornecedor?
//   4. Alguma assinatura ficou sem termos — isto é, sem preço resolvível?
//   5. Alguma versão vigente se sobrepõe a outra do mesmo plano?
import { prismaAdmin as prisma } from "@/lib/db";
import { vitrineDePlanos } from "@/lib/endurance/plan-showcase";
import { condicoesDaAssinatura } from "@/lib/endurance/plan-store";
import {
  contratoVigente,
  millicentsParaCents,
  precoMinimoExcedenteCents,
} from "@/lib/endurance/fiscal-supplier";
import { centsParaBRLSimples } from "@/lib/endurance/billing-engine";

/**
 * O catálogo existe neste banco?
 *
 * Rodar ANTES de `migrate deploy` é o uso previsto (DEPLOY.md §6), e aí as
 * tabelas ainda não existem. Estourar com "relation does not exist" seria
 * trocar a resposta — "ainda não subiu" — por um stack trace.
 */
async function catalogoExiste(): Promise<boolean> {
  const r = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM information_schema.tables
     WHERE table_schema = 'endurance_main'
       AND table_name IN ('Plan', 'PlanVersion')`;
  return Number(r[0].n) === 2;
}

let falhas = 0;
let avisos = 0;
const ok = (cond: boolean, msg: string) => {
  if (!cond) falhas++;
  console.log(`    ${cond ? "✓" : "✗"} ${msg}`);
};
const avisar = (msg: string) => {
  avisos++;
  console.log(`    ! ${msg}`);
};

if (!(await catalogoExiste())) {
  console.log("");
  console.log("O catálogo comercial NÃO EXISTE neste banco.");
  console.log("  Plan e PlanVersion não estão no schema endurance_main.");
  console.log("");
  console.log("  É o estado esperado ANTES da subida. A vitrine funciona pelo");
  console.log("  recuo ao catálogo TypeScript, então /precos segue de pé — mas");
  console.log("  nada é editável e o painel não mostra plano nenhum.");
  console.log("");
  console.log("  Próximo passo: DEPLOY.md §6 (migrar, semear, conferir).");
  await prisma.$disconnect();
  process.exit(1);
}

console.log("\n1) Vitrine");
const vitrine = await vitrineDePlanos();
ok(vitrine.length > 0, `${vitrine.length} plano(s) à venda`);
if (vitrine.some((p) => p.origem === "catalogo"))
  avisar(
    "a vitrine está no RECUO ao catálogo TypeScript — o banco não tem " +
      "catálogo publicado, ou está inacessível",
  );
for (const p of vitrine)
  console.log(
    `      ${p.name} (${p.id}) v${p.versao ?? "—"} · ` +
      `${centsParaBRLSimples(p.preco.mensalidadeCents)}` +
      (p.preco.percentualBps > 0
        ? ` + ${p.preco.percentualBps / 100}%`
        : "") +
      (p.preco.tetoCents > 0
        ? ` · teto ${centsParaBRLSimples(p.preco.tetoCents)}`
        : ""),
  );

console.log("\n2) Planos publicados sem versão vigente");
const agora = new Date();
const publicados = await prisma.plan.findMany({
  where: { status: "active" },
  include: {
    versions: {
      where: {
        effectiveFrom: { lte: agora },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: agora } }],
      },
    },
  },
});
const semPreco = publicados.filter((p) => p.versions.length === 0);
ok(
  semPreco.length === 0,
  semPreco.length === 0
    ? "nenhum"
    : `${semPreco.map((p) => p.id).join(", ")} — contrato nasceria sem preço`,
);

console.log("\n3) Excedente fiscal contra o custo do fornecedor");
const contrato = await contratoVigente();
if (!contrato) {
  avisar("sem contrato de fornecedor cadastrado: nada com que comparar");
} else {
  const custo = millicentsParaCents(contrato.custoExcedenteMillicents);
  const minimo = precoMinimoExcedenteCents(contrato.custoExcedenteMillicents);
  console.log(
    `      ${contrato.provider}: custo ${centsParaBRLSimples(custo)}/doc` +
      `${contrato.contratado ? "" : " (REFERÊNCIA, não contrato assinado)"}`,
  );
  const vigentes = await prisma.planVersion.findMany({
    where: {
      effectiveFrom: { lte: agora },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: agora } }],
    },
    select: { planId: true, version: true, fiscalOverageCents: true },
  });
  const deficit = vigentes.filter((v) => v.fiscalOverageCents < custo);
  const magro = vigentes.filter(
    (v) => v.fiscalOverageCents >= custo && v.fiscalOverageCents < minimo,
  );
  ok(
    deficit.length === 0,
    deficit.length === 0
      ? "nenhuma versão cobra abaixo do custo"
      : deficit
          .map((v) => `${v.planId} v${v.version}`)
          .join(", ") + " — cada nota acima da franquia dá PREJUÍZO",
  );
  for (const v of magro)
    avisar(
      `${v.planId} v${v.version} cobre o custo mas fica abaixo da margem ` +
        `mínima de ${centsParaBRLSimples(minimo)}`,
    );
}

console.log("\n4) Assinaturas sem preço resolvível");
const assinaturas = await prisma.subscription.findMany({
  select: {
    organizationId: true,
    plan: true,
    planVersionId: true,
    status: true,
    organization: { select: { slug: true } },
  },
});
const orfas: string[] = [];
for (const s of assinaturas) {
  const t = await condicoesDaAssinatura(s);
  if (!t) orfas.push(`${s.organization.slug} (${s.plan})`);
}
ok(
  orfas.length === 0,
  orfas.length === 0
    ? `${assinaturas.length} assinatura(s), todas com termos`
    : `${orfas.join(", ")} — o fechamento não saberia quanto cobrar`,
);

console.log("\n5) Sobreposição de versões vigentes");
const porPlano = new Map<string, number>();
const todasVigentes = await prisma.planVersion.findMany({
  where: {
    effectiveFrom: { lte: agora },
    OR: [{ effectiveTo: null }, { effectiveTo: { gt: agora } }],
  },
  select: { planId: true },
});
for (const v of todasVigentes)
  porPlano.set(v.planId, (porPlano.get(v.planId) ?? 0) + 1);
const sobrepostos = [...porPlano.entries()].filter(([, n]) => n > 1);
ok(
  sobrepostos.length === 0,
  sobrepostos.length === 0
    ? "nenhuma"
    : sobrepostos
        .map(([id, n]) => `${id} com ${n} versões vigentes`)
        .join(", "),
);

console.log(
  `\n${falhas === 0 ? "OK" : "FALHOU"}: ${falhas} falha(s), ${avisos} aviso(s)\n`,
);
await prisma.$disconnect();
process.exit(falhas === 0 ? 0 : 1);
