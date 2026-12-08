/**
 * Exercita a contratação de ponta a ponta contra o SANDBOX do Asaas.
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/check-contratacao-asaas.mts
 *
 * Diferente de `verificar-contratacao.mts`, que simula os estados escrevendo
 * no banco, este aqui fala com o gateway de verdade: cria cliente, cria
 * assinatura com cartão, confere o agendamento da primeira cobrança e
 * cancela.
 *
 * TRÊS TRAVAS, porque este script mexe com cobrança:
 *
 *  1. Recusa rodar se `ASAAS_ENV` não for exatamente "sandbox".
 *  2. Recusa rodar se o banco for o de produção, a menos que você passe
 *     `--sei-o-que-estou-fazendo`. O host do banco é impresso antes de tudo.
 *  3. Confere a autenticação no gateway ANTES de criar qualquer coisa.
 *
 * Tudo que é criado é removido no `finally`: assinatura no gateway primeiro,
 * empresa depois.
 *
 * SOBRE A RECUSA DE CARTÃO: o sandbox do Asaas não a simula neste endpoint.
 * Os cartões de recusa publicados por eles são aceitos pelo /subscriptions —
 * verificado com vencimento hoje e em D+7, ambos aprovaram. Então o script
 * TENTA a recusa e, se o gateway aceitar, registra como não verificável em
 * vez de acusar falha. O comportamento do nosso lado diante de uma recusa
 * está coberto em tests/unit/contratacao-recusa.test.ts, que não depende do
 * humor do sandbox.
 */
import { prisma } from "../lib/db";
import { createWorkspace } from "../lib/endurance/workspace";
import { estadoDoCadastro } from "../lib/endurance/cadastro-etapas";
import {
  contratarComCartao,
  cancelarDuranteTeste,
} from "../lib/endurance/trial-cartao";
import { assertSubscriptionActive } from "../lib/endurance/plan-limits";
import { resolveBillingProvider } from "../lib/endurance/billing-provider";
import { TRIAL_DAYS } from "../lib/endurance/billing";

const falhas: string[] = [];
const pulados: string[] = [];
const ok = (b: boolean, t: string, d = "") => {
  console.log(`  ${b ? "ok    " : "FALHOU"} ${t}${d ? " :: " + d : ""}`);
  if (!b) falhas.push(t);
};
const pulado = (t: string, porque: string) => {
  console.log(`  pulado ${t}\n         ↳ ${porque}`);
  pulados.push(t);
};

/** Cartões de teste publicados pelo Asaas. */
const CARTAO_APROVADO = { number: "4539656048392220", bandeira: "Visa" };
const CARTAO_RECUSADO = { number: "5184019740373151", bandeira: "Mastercard" };

/** CPF sintético que passa no dígito verificador. Não é de ninguém. */
const CPF_TESTE = "11144477735";

const cartao = (number: string, email: string) => ({
  holderName: "ZZ TESTE CONTRATACAO",
  number,
  expiryMonth: "12",
  expiryYear: String(new Date().getFullYear() + 3),
  ccv: "123",
  holderEmail: email,
  holderCpfCnpj: CPF_TESTE,
  holderPostalCode: "13010001",
  holderAddressNumber: "100",
  holderPhone: "1933334444",
  remoteIp: "127.0.0.1",
});

// ---------------------------------------------------------------- travas
const hostDoBanco = (process.env.DATABASE_URL ?? "").replace(
  /^.*@([^/?]+).*$/,
  "$1",
);
const ehProducao = hostDoBanco.includes("ep-delicate-queen-acv3kyz8");
const forcado = process.argv.includes("--sei-o-que-estou-fazendo");

console.log(`banco:  ${hostDoBanco || "(DATABASE_URL ausente)"}`);
console.log(`asaas:  ${process.env.ASAAS_ENV ?? "(ASAAS_ENV ausente)"}`);
console.log();

if (process.env.ASAAS_ENV !== "sandbox") {
  console.error(
    "ABORTADO: ASAAS_ENV precisa ser exatamente 'sandbox'.\n" +
      "Este script cria assinatura e cobra cartão de verdade no ambiente que estiver configurado.",
  );
  process.exit(1);
}
if (ehProducao && !forcado) {
  console.error(
    "ABORTADO: o DATABASE_URL aponta para o banco de produção.\n" +
      "Aponte para o banco de staging, ou passe --sei-o-que-estou-fazendo se for mesmo a intenção.",
  );
  process.exit(1);
}

const provider = resolveBillingProvider();
if (!provider.external) {
  console.error(
    "ABORTADO: sem ASAAS_API_KEY o provedor resolvido é o 'manual', que não fala com gateway nenhum.",
  );
  process.exit(1);
}

// --------------------------------------------------- pré-voo: migrações
try {
  await prisma.$queryRaw`SELECT "paymentMethodAt" FROM "Subscription" LIMIT 1`;
} catch {
  console.error(
    "ABORTADO: a coluna paymentMethodAt não existe neste banco.\n" +
      "Rode `npx prisma migrate deploy` apontando para ele antes deste script.",
  );
  process.exit(1);
}

// ----------------------------------------------- pré-voo: o gateway aceita?
//
// Sem isto, uma chave inválida não para o teste: ele segue adiante e produz
// vinte asserções sem sentido — e pior, algumas PASSAM pelo motivo errado.
// Um teste que passa pelo motivo errado é pior do que um que falha.
{
  const r = await fetch("https://api-sandbox.asaas.com/v3/myAccount", {
    headers: {
      access_token: process.env.ASAAS_API_KEY ?? "",
      "User-Agent": "ENDURANCE",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) {
    const corpo = (await r.text()).slice(0, 200).replace(/\s+/g, " ");
    console.error(
      `ABORTADO: o gateway não aceitou a chave (HTTP ${r.status}).\n  ${corpo}\n\n` +
        "Confira, nesta ordem:\n" +
        "  1. a chave é do painel de SANDBOX (sandbox.asaas.com), conta separada da de produção;\n" +
        "  2. foi copiada inteira — as chaves do Asaas passam de 160 caracteres;\n" +
        "  3. NÃO escape o `$` como `\\$` neste arquivo. O --env-file do Node não\n" +
        "     expande variáveis, então a barra vira parte da chave. O aviso de escape\n" +
        "     no DEPLOY.md vale para o .env lido pelo Next, que é outro leitor.",
    );
    await prisma.$disconnect();
    await new Promise((r) => setTimeout(r, 150));
    process.exit(1);
  }
}

// ------------------------------------------------------------------ teste
const criadas: string[] = [];

/** Empresa descartável já parada na etapa de pagamento. */
async function empresaAguardandoPagamento(sufixo: string) {
  const email = `zzasaas-${sufixo}-${Date.now()}@exemplo.invalid`;
  const { orgId } = await createWorkspace({
    name: `ZZ Asaas ${sufixo} ${Date.now()}`,
    niche: "mercado_varejo",
    moduleIds: [],
    owner: { name: "ZZ Teste", email, passwordHash: "x" },
  });
  criadas.push(orgId);
  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: { pendingPlan: "professional" },
  });
  return { orgId, email };
}

try {
  console.log(`TRIAL_DAYS = ${TRIAL_DAYS}\n`);

  // ---------------------------------------------- 1. estado inicial
  const a = await empresaAguardandoPagamento("fluxo");

  console.log("── a conta nasce sem contratação ──");
  const inicial = await prisma.subscription.findUnique({
    where: { organizationId: a.orgId },
    select: { status: true, paymentMethodAt: true },
  });
  ok(inicial?.status === "incomplete", "nasce em incomplete");
  ok(inicial?.paymentMethodAt === null, "sem cartão");
  const e1 = await estadoDoCadastro(a.orgId);
  ok(e1.pendente === "pagamento", "com plano escolhido, falta pagar");
  const v1 = await assertSubscriptionActive(a.orgId);
  ok(!v1.ok, "escolher plano NÃO libera o sistema", v1.error ?? "");

  // ---------------------------------------------- 2. recusa (se der)
  console.log(`\n── cartão de recusa (${CARTAO_RECUSADO.bandeira}) ──`);
  const b = await empresaAguardandoPagamento("recusa");
  const rRec = await contratarComCartao(
    b.orgId,
    cartao(CARTAO_RECUSADO.number, b.email),
    b.email,
  );

  if (!rRec.ok) {
    ok(rRec.recusado === true, "marcada como recusa, não erro de sistema");
    const sb = await prisma.subscription.findUnique({
      where: { organizationId: b.orgId },
    });
    ok(sb?.status === "incomplete", "status segue incomplete");
    ok(sb?.paymentMethodAt === null, "nenhum cartão registrado");
    ok(sb?.pendingPlan === "professional", "plano preservado");
  } else {
    pulado(
      "caminho de recusa",
      "o sandbox ACEITOU o cartão de recusa (confirmado também com vencimento " +
        "hoje). Coberto por tests/unit/contratacao-recusa.test.ts.",
    );
    // Aceitou: desfaz para não deixar assinatura viva no gateway.
    await cancelarDuranteTeste(b.orgId);
  }

  // ---------------------------------------------- 3. contratação real
  console.log(`\n── contratação (${CARTAO_APROVADO.bandeira}) ──`);
  const rOk = await contratarComCartao(
    a.orgId,
    cartao(CARTAO_APROVADO.number, a.email),
    a.email,
  );
  ok(rOk.ok, "a contratação passa", rOk.error ?? "");

  const s2 = await prisma.subscription.findUnique({
    where: { organizationId: a.orgId },
  });
  ok(s2?.status === "trialing", "status vira trialing", String(s2?.status));
  ok(Boolean(s2?.paymentMethodAt), "paymentMethodAt gravado");
  ok(Boolean(s2?.asaasSubscriptionId), "assinatura criada no gateway");
  ok(Boolean(s2?.cardBrand), "bandeira devolvida", s2?.cardBrand ?? "");
  ok(Boolean(s2?.cardLast4), "últimos 4 dígitos guardados", s2?.cardLast4 ?? "");
  ok(s2?.pendingPlan === null, "pendingPlan zerado");

  const dias = s2?.firstChargeAt
    ? Math.round((s2.firstChargeAt.getTime() - Date.now()) / 86400_000)
    : -1;
  ok(
    dias >= TRIAL_DAYS - 1 && dias <= TRIAL_DAYS,
    `primeira cobrança em ~${TRIAL_DAYS} dias`,
    `${dias} dia(s)`,
  );

  const e2 = await estadoDoCadastro(a.orgId);
  ok(e2.pendente === null, "cadastro concluído");
  const v2 = await assertSubscriptionActive(a.orgId);
  ok(v2.ok, "sistema liberado");

  // ---------------------------------------------- 4. duplicidade
  console.log("\n── segunda contratação não pode passar ──");
  const rDup = await contratarComCartao(
    a.orgId,
    cartao(CARTAO_APROVADO.number, a.email),
    a.email,
  );
  ok(!rDup.ok, "recusa duplicar", rDup.error ?? "");
  ok(
    (rDup.error ?? "").includes("já tem um cartão"),
    "e pelo motivo certo, não por acaso",
    rDup.error ?? "",
  );

  // ---------------------------------------------- 5. cancelamento
  console.log("\n── cancelamento durante o teste ──");
  const c = await cancelarDuranteTeste(a.orgId);
  ok(c.ok, "cancela no gateway e aqui", c.error ?? "");
  const s3 = await prisma.subscription.findUnique({
    where: { organizationId: a.orgId },
    select: { status: true, firstChargeAt: true },
  });
  ok(s3?.status === "canceled", "status vira canceled");
  ok(s3?.firstChargeAt === null, "a data da cobrança é apagada");

  console.log(
    falhas.length
      ? `\n${falhas.length} falha(s)`
      : `\nTudo certo.${pulados.length ? ` ${pulados.length} pulado(s) por limitação do sandbox.` : ""}`,
  );
} finally {
  for (const orgId of criadas) {
    const sub = await prisma.subscription.findUnique({
      where: { organizationId: orgId },
      select: { asaasSubscriptionId: true },
    });
    // Rede de segurança: se o teste morreu no meio, a assinatura pode ter
    // ficado viva no gateway. Cancelar é barato; deixar cobrando, não.
    if (sub?.asaasSubscriptionId) {
      const r = await provider.cancelSubscription(sub.asaasSubscriptionId);
      console.log(
        `[limpeza] ${sub.asaasSubscriptionId}: ${r.ok ? "cancelada no gateway" : "FALHOU — cancele à mão no painel"}`,
      );
    }
    await prisma.user.deleteMany({ where: { organizationId: orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
  }
  console.log(`[limpeza] ${criadas.length} empresa(s) de teste removida(s)`);
  await prisma.$disconnect();
  await new Promise((r) => setTimeout(r, 150));
  process.exit(falhas.length ? 1 : 0);
}
