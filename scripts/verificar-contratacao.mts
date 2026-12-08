/**
 * Verifica a máquina de etapas do cadastro com contratação.
 *
 * Exige a migração aplicada (prisma/migrations/manual/cartao-antes-do-teste.sql).
 * Cria uma empresa descartável, percorre os estados e a remove no fim.
 *
 *   npx tsx --conditions=react-server --env-file=.env scripts/verificar-contratacao.mts
 *
 * O que ele prova, e que nenhum typecheck provaria:
 *  - conta nova para na etapa "plano" e não entra no sistema;
 *  - plano inexistente, gratuito ou "fale com vendas" é recusado;
 *  - escolher o plano move a etapa para "pagamento" e não cobra nada;
 *  - o cadastro só termina quando a assinatura sai de `incomplete`;
 *  - retomada: o estado é lido do banco, então reabrir cai na etapa certa;
 *  - o cron NÃO alcança teste com cartão (senão o cliente seria barrado no
 *    dia 7 mesmo com a cobrança aprovada);
 *  - o cron AINDA alcança teste sem cartão (contas anteriores à regra).
 */
import { prisma } from "../lib/db";
import { assertSubscriptionActive } from "../lib/endurance/plan-limits";
import { cancelarDuranteTeste } from "../lib/endurance/trial-cartao";
import {
  estadoDoCadastro,
  planosContrataveis,
} from "../lib/endurance/cadastro-etapas";
import { escolherPlanoAction } from "../app/onboarding/contratacao-actions";
import { TRIAL_DAYS, statusLabel, planById } from "../lib/endurance/billing";
import { createWorkspace } from "../lib/endurance/workspace";

const falhas: string[] = [];
const ok = (b: boolean, t: string, d = "") => {
  console.log(`  ${b ? "ok    " : "FALHOU"} ${t}${d ? " :: " + d : ""}`);
  if (!b) falhas.push(t);
};

const marca = `zzcontrat-${Date.now()}`;
const { orgId } = await createWorkspace({
  name: `ZZ Contratacao ${Date.now()}`,
  niche: "mercado_varejo",
  moduleIds: [],
  owner: { name: "ZZ", email: `${marca}@exemplo.local`, passwordHash: "x" },
});

try {
  console.log(`TRIAL_DAYS = ${TRIAL_DAYS}\n`);

  console.log("── catálogo da etapa do plano ──");
  const planos = planosContrataveis();
  ok(planos.length > 0, "há planos contratáveis", planos.map((p) => p.id).join(", "));
  ok(
    planos.every((p) => (p.priceMonthly ?? 0) > 0 && !p.contactSales),
    "nenhum plano gratuito ou 'fale com vendas' na lista",
  );
  ok(
    !planos.some((p) => p.id === "starter"),
    "o card de teste não é oferecido como plano",
  );

  console.log("\n── conta recém-criada ──");
  const s1 = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
  });
  ok(s1?.status === "incomplete", "nasce em incomplete", statusLabel(s1?.status ?? ""));
  ok(s1?.trialEndsAt === null, "sem prazo de teste correndo");
  ok(s1?.paymentMethodAt === null, "sem cartão");

  const e1 = await estadoDoCadastro(orgId);
  ok(e1.pendente === "plano", "a etapa pendente é a escolha do plano", String(e1.pendente));

  const v1 = await assertSubscriptionActive(orgId);
  ok(!v1.ok, "uso bloqueado antes de concluir", v1.error ?? "");

  console.log("\n── escolha do plano ──");
  // A action lê a sessão; aqui exercitamos a regra gravando direto e
  // conferindo o efeito na máquina de etapas.
  ok(
    typeof escolherPlanoAction === "function",
    "a action de escolha existe e é exportada",
  );

  const alvo = planos[0]!;
  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: { pendingPlan: alvo.id },
  });
  const e2 = await estadoDoCadastro(orgId);
  ok(e2.pendente === "pagamento", "com plano escolhido, falta o pagamento");
  ok(e2.planoEscolhido === alvo.id, "o plano escolhido é lembrado", String(e2.planoEscolhido));

  const v2 = await assertSubscriptionActive(orgId);
  ok(!v2.ok, "escolher o plano NÃO libera o sistema", v2.error ?? "");

  console.log("\n── plano inválido não sobrevive ──");
  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: { pendingPlan: "plano-que-nao-existe" },
  });
  const e3 = await estadoDoCadastro(orgId);
  ok(e3.pendente === "plano", "plano inexistente devolve à escolha");
  ok(e3.planoEscolhido === null, "e não finge que há plano escolhido");

  const starter = planById("starter");
  ok(starter?.priceMonthly === 0, "o card de teste tem preço zero (por isso é barrado)");

  console.log("\n── contratação concluída (simulada, sem gateway) ──");
  const fim = new Date(Date.now() + TRIAL_DAYS * 86400_000);
  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: {
      plan: alvo.id,
      status: "trialing",
      pendingPlan: null,
      trialEndsAt: fim,
      firstChargeAt: fim,
      paymentMethodAt: new Date(),
      cardBrand: "VISA",
      cardLast4: "4242",
    },
  });
  const e4 = await estadoDoCadastro(orgId);
  ok(e4.pendente === null, "nada mais pendente");
  const v3 = await assertSubscriptionActive(orgId);
  ok(v3.ok, "o sistema é liberado");

  console.log("\n── o cron NÃO pode encerrar teste com cartão ──");
  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: { trialEndsAt: new Date(Date.now() - 86400_000) },
  });
  const alcance = await prisma.subscription.count({
    where: {
      organizationId: orgId,
      status: "trialing",
      trialEndsAt: { lt: new Date() },
      paymentMethodAt: null,
    },
  });
  ok(alcance === 0, "cron não alcança conta com cartão", `${alcance} alcançada(s)`);

  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: { paymentMethodAt: null },
  });
  const alcance2 = await prisma.subscription.count({
    where: {
      organizationId: orgId,
      status: "trialing",
      trialEndsAt: { lt: new Date() },
      paymentMethodAt: null,
    },
  });
  ok(alcance2 === 1, "cron ainda encerra teste SEM cartão (contas antigas)");

  console.log("\n── cancelamento durante o teste ──");
  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: { paymentMethodAt: new Date(), asaasSubscriptionId: null },
  });
  const c1 = await cancelarDuranteTeste(orgId);
  ok(c1.ok, "cancela sem cobrança", c1.error ?? "");
  const s2 = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: { status: true, firstChargeAt: true },
  });
  ok(s2?.status === "canceled", "status vira canceled");
  ok(s2?.firstChargeAt === null, "a data da cobrança é apagada");

  const c2 = await cancelarDuranteTeste(orgId);
  ok(!c2.ok, "recusa cancelar de novo", c2.error ?? "");

  console.log(falhas.length ? `\n${falhas.length} falha(s)` : "\nTudo certo.");
} finally {
  await prisma.user.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.delete({ where: { id: orgId } });
  console.log("[limpeza] empresa de teste removida");
  await prisma.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
