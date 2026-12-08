// Fixa cada assinatura na versão de plano vigente — SE isso não mudar nada.
//
// Uso (ensaio, padrão):  npx tsx --conditions=react-server --env-file=.env scripts/fixar-assinaturas-na-versao.mts
// Uso (aplicando):       npx tsx --conditions=react-server --env-file=.env scripts/fixar-assinaturas-na-versao.mts --aplicar
//
// Por que existe. Assinaturas anteriores ao catálogo no banco têm
// `planVersionId` nulo: resolvem termos pelo RECUO ao catálogo TypeScript,
// corretamente, mas não estão presas a nenhuma versão. Enquanto for assim,
// o que elas pagam depende do CÓDIGO publicado, não de um contrato gravado —
// e o versionamento existe justamente para que o preço de quem já assinou
// não dependa do próximo deploy.
//
// A REGRA DE SEGURANÇA, e o motivo de o ensaio ser o padrão: fixar só pode
// acontecer onde os termos resolvidos HOJE são idênticos, campo a campo, aos
// termos da versão que seria gravada. Qualquer divergência — um centavo, uma
// nota de franquia — e aquela assinatura é PULADA, porque fixá-la seria
// reprecificar um contrato existente pelas costas do cliente.
import { prismaAdmin as prisma } from "@/lib/db";
import { condicoesDaAssinatura, termosDaVersao } from "@/lib/endurance/plan-store";

const aplicar = process.argv.includes("--aplicar");

const say = (s = "") => console.log(s);
say(`modo  : ${aplicar ? "APLICANDO" : "ENSAIO (nada será escrito)"}`);
say(`banco : ${(process.env.DATABASE_URL ?? "").replace(/.*@/, "").replace(/\/.*/, "")}`);

/** Os campos que decidem quanto o cliente paga. Divergência aqui veta. */
function assinatura(t: NonNullable<Awaited<ReturnType<typeof condicoesDaAssinatura>>>) {
  return JSON.stringify({
    estrategia: t.condicoes.estrategia,
    mensalidadeCents: t.condicoes.mensalidadeCents,
    percentualBps: t.condicoes.percentualBps,
    tetoCents: t.condicoes.tetoCents,
    seats: t.entitlements.seats,
    extraSeatCents: t.entitlements.extraSeatCents,
    aiCredits: t.entitlements.aiCredits,
    fiscalDocs: t.entitlements.fiscalDocs,
    fiscalOverageCents: t.entitlements.fiscalOverageCents,
  });
}

const agora = new Date();
const subs = await prisma.subscription.findMany({
  where: { planVersionId: null },
  select: {
    id: true, plan: true, status: true, planVersionId: true, planRefId: true,
    organization: { select: { slug: true } },
  },
});
say(`\n${subs.length} assinatura(s) sem versão fixada\n`);

let fixaveis = 0, pulados = 0;
const paraFixar: { id: string; versionId: string; planId: string }[] = [];

for (const s of subs) {
  const rotulo = `${s.organization.slug} (${s.plan}, ${s.status})`;

  const hoje = await condicoesDaAssinatura(s);
  if (!hoje) { say(`  PULA  ${rotulo} :: não resolve termos nem hoje`); pulados++; continue; }

  const versao = await prisma.planVersion.findFirst({
    where: {
      planId: s.plan,
      effectiveFrom: { lte: agora },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: agora } }],
    },
    orderBy: { version: "desc" },
  });
  if (!versao) {
    // "starter" cai aqui sempre, e isso é correto, não lacuna: é o CARD DE
    // TESTE, derivado do Professional em `lib/endurance/billing.ts`, com
    // mensalidade zero. Não é plano vendido, não está no seed e não deve
    // estar — fixar um teste em versão gravaria contrato onde não há.
    const motivo =
      s.plan === "starter"
        ? "plano de TESTE (card derivado, R$ 0) — não se fixa em versão"
        : "nenhuma versão vigente para este plano";
    say(`  PULA  ${rotulo} :: ${motivo}`);
    pulados++;
    continue;
  }

  const depois = await termosDaVersao(versao.id);
  if (!depois) { say(`  PULA  ${rotulo} :: a versão não resolve termos`); pulados++; continue; }

  const antes = assinatura(hoje);
  const dps = assinatura(depois);
  if (antes !== dps) {
    say(`  PULA  ${rotulo} :: FIXAR MUDARIA O PREÇO`);
    say(`        hoje  ${antes}`);
    say(`        v${versao.version}    ${dps}`);
    pulados++;
    continue;
  }

  say(`  fixa  ${rotulo} → v${versao.version} · R$ ${(hoje.condicoes.mensalidadeCents / 100).toFixed(2)} (idêntico)`);
  paraFixar.push({ id: s.id, versionId: versao.id, planId: s.plan });
  fixaveis++;
}

say(`\n${fixaveis} fixável(eis) · ${pulados} pulada(s)`);

if (!aplicar) {
  say("\nEnsaio: nada foi escrito. Para aplicar, repita com --aplicar.");
  await prisma.$disconnect();
  process.exit(0);
}

if (paraFixar.length === 0) {
  say("\nNada a fazer.");
  await prisma.$disconnect();
  process.exit(0);
}

// Uma transação: ou todas as assinaturas ficam presas a uma versão, ou
// nenhuma. Um estado misto obrigaria a próxima pessoa a descobrir onde parou.
await prisma.$transaction(
  paraFixar.map((p) =>
    prisma.subscription.update({
      where: { id: p.id },
      // planRefId junto: a relação Plan.subscriptions depende dele, e deixar
      // um sem o outro faz o painel contar zero contrato num plano que tem.
      data: { planVersionId: p.versionId, planRefId: p.planId },
    }),
  ),
);
say(`\n${paraFixar.length} assinatura(s) fixada(s).`);

const sobraram = await prisma.subscription.count({ where: { planVersionId: null } });
say(`restam sem versão: ${sobraram}`);
await prisma.$disconnect();
