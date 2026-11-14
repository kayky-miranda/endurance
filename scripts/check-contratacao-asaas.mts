/**
 * Exercita a contratação de ponta a ponta contra o SANDBOX do Asaas.
 *
 *   npx tsx --env-file=.env.staging.local scripts/check-contratacao-asaas.mts
 *
 * Diferente de `verificar-contratacao.mts`, que simula os estados escrevendo
 * no banco, este aqui fala com o gateway de verdade: cria cliente, cria
 * assinatura com cartão, recebe recusa, recebe aprovação e cancela.
 *
 * TRÊS TRAVAS, porque este script mexe com cobrança:
 *
 *  1. Recusa rodar se `ASAAS_ENV` não for exatamente "sandbox".
 *  2. Recusa rodar se o banco for o de produção, a menos que você passe
 *     `--sei-o-que-estou-fazendo`. O host do banco é impresso antes de tudo.
 *  3. Limpa no `finally`: cancela a assinatura no gateway e apaga a empresa.
 *
 * Cartões de teste do próprio Asaas (docs.asaas.com, "Testando pagamento com
 * cartão de crédito"). Não são cartões de ninguém.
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
const ok = (b: boolean, t: string, d = "") => {
  console.log(`  ${b ? "ok    " : "FALHOU"} ${t}${d ? " :: " + d : ""}`);
  if (!b) falhas.push(t);
};

/** Cartões de teste publicados pelo Asaas. */
const CARTAO_APROVADO = { number: "4539656048392220", bandeira: "Visa" };
const CARTAO_RECUSADO = { number: "5184019740373151", bandeira: "Mastercard" };

/** CPF sintético que passa no dígito verificador. Não é de ninguém. */
const CPF_TESTE = "11144477735";

const base = (number: string) => ({
  holderName: "ZZ TESTE CONTRATACAO",
  number,
  expiryMonth: "12",
  expiryYear: String(new Date().getFullYear() + 3),
  ccv: "123",
  holderEmail: "",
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
// Sem isto, uma chave inválida não para o teste: ele segue adiante e
// produz vinte asserções sem sentido — e pior, algumas PASSAM pelo motivo
// errado ("recusa duplicar a contratação" passa porque tudo falha). Um teste
// que passa pelo motivo errado é pior do que um que falha.
{
  const r = await fetch(
    `${process.env.ASAAS_ENV === "production" ? "https://api.asaas.com/v3" : "https://api-sandbox.asaas.com/v3"}/myAccount`,
    {
      headers: {
        access_token: process.env.ASAAS_API_KEY ?? "",
        "User-Agent": "ENDURANCE",
      },
      signal: AbortSignal.timeout(15_000),
    },
  );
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
    // Uma folga antes de sair: sem ela o Node no Windows fecha com os sockets
    // do fetch ainda abertos e imprime um "Assertion failed" do libuv depois
    // da mensagem — o que faz parecer que a ferramenta quebrou, quando ela
    // acabou de fazer exatamente o que devia.
    await new Promise((r) => setTimeout(r, 150));
    process.exit(1);
  }
}

// ------------------------------------------------------------------ teste
const marca = `zzasaas-${Date.now()}`;
const email = `${marca}@exemplo.invalid`;
const { orgId } = await createWorkspace({
  name: `ZZ Asaas ${Date.now()}`,
  niche: "mercado_varejo",
  moduleIds: [],
  owner: { name: "ZZ Teste", email, passwordHash: "x" },
});
let assinaturaNoGateway: string | null = null;

try {
  console.log(`TRIAL_DAYS = ${TRIAL_DAYS}\n`);

  console.log("── a conta nasce sem contratação ──");
  const e1 = await estadoDoCadastro(orgId);
  ok(e1.pendente === "plano", "pendente: escolher o plano", String(e1.pendente));
  const v1 = await assertSubscriptionActive(orgId);
  ok(!v1.ok, "sistema bloqueado", v1.error ?? "");

  console.log("\n── escolha do plano ──");
  await prisma.subscription.update({
    where: { organizationId: orgId },
    data: { pendingPlan: "professional" },
  });
  const e2 = await estadoDoCadastro(orgId);
  ok(e2.pendente === "pagamento", "pendente: pagamento");
  const v2 = await assertSubscriptionActive(orgId);
  ok(!v2.ok, "escolher plano ainda NÃO libera o sistema");

  console.log(`\n── cartão RECUSADO (${CARTAO_RECUSADO.bandeira}) ──`);
  const r1 = await contratarComCartao(
    orgId,
    { ...base(CARTAO_RECUSADO.number), holderEmail: email },
    email,
  );
  ok(!r1.ok, "a contratação falha", r1.error ?? "");
  ok(r1.recusado === true, "marcada como RECUSA, não como erro de sistema");

  const s1 = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
  });
  ok(s1?.status === "incomplete", "status segue incomplete");
  ok(s1?.paymentMethodAt === null, "nenhum cartão foi registrado");
  ok(s1?.pendingPlan === "professional", "o plano escolhido foi preservado");
  const e3 = await estadoDoCadastro(orgId);
  ok(e3.pendente === "pagamento", "dá para tentar de novo sem refazer nada");

  console.log(`\n── nova tentativa, cartão APROVADO (${CARTAO_APROVADO.bandeira}) ──`);
  const r2 = await contratarComCartao(
    orgId,
    { ...base(CARTAO_APROVADO.number), holderEmail: email },
    email,
  );
  ok(r2.ok, "a contratação passa", r2.error ?? "");

  const s2 = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
  });
  assinaturaNoGateway = s2?.asaasSubscriptionId ?? null;
  ok(s2?.status === "trialing", "status vira trialing", String(s2?.status));
  ok(Boolean(s2?.paymentMethodAt), "paymentMethodAt gravado");
  ok(Boolean(s2?.asaasSubscriptionId), "assinatura criada no gateway");
  ok(Boolean(s2?.cardBrand), "bandeira devolvida pelo gateway", s2?.cardBrand ?? "");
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

  const e4 = await estadoDoCadastro(orgId);
  ok(e4.pendente === null, "cadastro concluído");
  const v3 = await assertSubscriptionActive(orgId);
  ok(v3.ok, "sistema liberado");

  console.log("\n── segunda contratação não pode passar ──");
  const r3 = await contratarComCartao(
    orgId,
    { ...base(CARTAO_APROVADO.number), holderEmail: email },
    email,
  );
  ok(!r3.ok, "recusa duplicar a contratação", r3.error ?? "");

  console.log("\n── cancelamento durante o teste ──");
  const c1 = await cancelarDuranteTeste(orgId);
  ok(c1.ok, "cancela no gateway e aqui", c1.error ?? "");
  const s3 = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: { status: true, firstChargeAt: true, asaasSubscriptionId: true },
  });
  ok(s3?.status === "canceled", "status vira canceled");
  ok(s3?.firstChargeAt === null, "a data da cobrança é apagada");
  if (s3?.asaasSubscriptionId === null) assinaturaNoGateway = null;

  console.log(falhas.length ? `\n${falhas.length} falha(s)` : "\nTudo certo.");
} finally {
  // Rede de segurança: se o teste morreu no meio, a assinatura pode ter
  // ficado viva no gateway. Cancelar é barato; deixar cobrando, não.
  if (assinaturaNoGateway) {
    const r = await provider.cancelSubscription(assinaturaNoGateway);
    console.log(
      `[limpeza] assinatura ${assinaturaNoGateway} no gateway: ${r.ok ? "cancelada" : "FALHOU — cancele à mão no painel"}`,
    );
  }
  await prisma.user.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.delete({ where: { id: orgId } });
  console.log("[limpeza] empresa de teste removida");
  await prisma.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
