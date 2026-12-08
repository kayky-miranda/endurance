// Confere que cota e fatura leem a MESMA franquia, contra o banco apontado.
//
// Uso: npx tsx --conditions=react-server --env-file=.env.staging.local scripts/check-entitlements.mts
//
// Aponta a assinatura para cada versão de plano vigente, lê as cotas pelos
// módulos reais (ai-credits e fiscal-quota) e compara com a versão. Restaura o
// estado ao final. Só mexe em campos de plano; não emite fatura nem cobra.
import { prisma } from "@/lib/db";
import { getAiBalance } from "@/lib/endurance/ai-credits";
import { getFiscalDocBalance } from "@/lib/endurance/fiscal-quota";
import { entitlementsDaOrganizacao } from "@/lib/endurance/plan-store";

const SLUG = "mercado-boa-compra";
let falhas = 0;
const ok = (cond: boolean, msg: string) => {
  if (!cond) falhas++;
  console.log(`    ${cond ? "✓" : "✗"} ${msg}`);
};

const org = await prisma.organization.findUnique({ where: { slug: SLUG } });
const sub = org
  ? await prisma.subscription.findUnique({
      where: { organizationId: org.id },
    })
  : null;
if (!org || !sub) {
  console.error(`${SLUG} sem organização ou assinatura.`);
  process.exit(1);
}

const snapshot = {
  plan: sub.plan,
  planRefId: sub.planRefId,
  planVersionId: sub.planVersionId,
  aiCreditsUsed: sub.aiCreditsUsed,
  fiscalDocsUsed: sub.fiscalDocsUsed,
};

const versoes = await prisma.planVersion.findMany({
  where: { effectiveTo: null },
  orderBy: [{ planId: "asc" }, { version: "desc" }],
  include: { plan: { select: { name: true, status: true } } },
});

try {
  for (const v of versoes) {
    await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        plan: v.planId,
        planRefId: v.planId,
        planVersionId: v.id,
        aiCreditsUsed: 0,
        fiscalDocsUsed: 0,
      },
    });

    console.log(
      `\n  ${v.plan.name} v${v.version} [${v.plan.status}] — versão diz: ` +
        `${v.aiCredits} créditos, ${v.fiscalDocs} docs, ` +
        `${v.fiscalOverageCents}c por excedente`,
    );

    const ent = await entitlementsDaOrganizacao(org.id);
    const ia = await getAiBalance(org.id);
    const fiscal = await getFiscalDocBalance(org.id);

    ok(ent?.aiCredits === v.aiCredits, `resolvedor: créditos = ${ent?.aiCredits}`);
    ok(ia.included === v.aiCredits, `ai-credits: teto = ${ia.included}`);
    if (v.fiscalDocs === -1) {
      ok(fiscal.unlimited, "fiscal-quota: sem teto");
    } else {
      ok(
        fiscal.included === v.fiscalDocs,
        `fiscal-quota: teto = ${fiscal.included}`,
      );
      ok(
        Math.round(fiscal.overageUnitAmount * 100) === v.fiscalOverageCents,
        `fiscal-quota: excedente = ${fiscal.overageUnitAmount}`,
      );
    }
  }
} finally {
  await prisma.subscription.update({
    where: { id: sub.id },
    data: snapshot,
  });
  const volta = await prisma.subscription.findUnique({ where: { id: sub.id } });
  const restaurou =
    volta?.plan === snapshot.plan &&
    volta?.planVersionId === snapshot.planVersionId &&
    volta?.fiscalDocsUsed === snapshot.fiscalDocsUsed;
  console.log(
    restaurou
      ? `\n✓ assinatura restaurada (${snapshot.plan}, ${
          snapshot.planVersionId ?? "catálogo"
        })`
      : "\n✗ ATENÇÃO: assinatura NÃO restaurada",
  );
  if (!restaurou) falhas++;
}

console.log(
  falhas === 0
    ? "✓ cota e versão concordam em todos os planos"
    : `✗ ${falhas} divergência(s)`,
);
await prisma.$disconnect();
process.exit(falhas === 0 ? 0 : 1);
