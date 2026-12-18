/**
 * Cobrança em dobro no cadastro do cartão — contra o SANDBOX do Asaas e o
 * banco de STAGING. Recusa qualquer outra coisa.
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-assinatura-dupla.mts
 *
 * Simula a resposta perdida: cria a assinatura no gateway SEM gravar aqui e
 * refaz o cadastro. Tem de sair UMA assinatura ativa. Limpa tudo no fim.
 */
import { readFileSync } from "node:fs";

const host = (u: string) => ((u.match(/@([^/:?]+)/) ?? [])[1] ?? "").replace("-pooler.", ".");
const prod = host(readFileSync(".env", "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "");
const chave = process.env.ASAAS_API_KEY ?? "";
if (!process.env.DATABASE_URL || host(process.env.DATABASE_URL) === prod || process.env.ASAAS_ENV !== "sandbox" || !chave.startsWith("$aact_hmlg")) {
  console.log("ABORTADO: só staging + sandbox do Asaas.");
  process.exit(1);
}
const { prismaAdmin: db } = await import("../lib/db.ts");
const { comEscopo } = await import("../lib/db-rls.ts");
const { asaasProvider } = await import("../lib/endurance/billing-providers/asaas.ts");
const { contratarComCartao } = await import("../lib/endurance/trial-cartao.ts");
const { createExternalSubscription } = await import("../lib/endurance/billing-service.ts");
const { termosParaContratarComRecuo } = await import("../lib/endurance/plan-contract.ts");

let falhas = 0;
const check = (ok: boolean, d: string, x: unknown = "") => {
  if (!ok) falhas++;
  console.log(`  ${ok ? "OK   " : "FALHA"} ${d}${x !== "" ? " :: " + JSON.stringify(x) : ""}`);
};
const CARTAO = {
  holderName: "ZZ ASSINATURA",
  number: "4539656048392220",
  expiryMonth: "12",
  expiryYear: String(new Date().getFullYear() + 3),
  ccv: "123",
  holderEmail: "zzassinatura@exemplo.invalid",
  holderCpfCnpj: "11144477735",
  holderPostalCode: "13010001",
  holderAddressNumber: "100",
  holderPhone: "1933334444",
  remoteIp: "177.0.0.1",
};
const ativas = async (org: string) => {
  const r = await asaasProvider.listarAssinaturasAtivas(org);
  if (!r.ok) throw new Error(r.error);
  return r.lista;
};

const org = await db.organization.create({ data: { slug: `zzassin-${Date.now()}`, name: "ZZ Assinatura Dupla", niche: "mercado_varejo", nicheLabel: "x" } });
try {
  await db.subscription.create({
    data: { organizationId: org.id, plan: "starter", status: "incomplete", seats: 1, currentPeriodStart: new Date(), currentPeriodEnd: new Date(), pendingPlan: "flex", billingDocument: "11144477735" },
  });
  const contrato = (await termosParaContratarComRecuo("flex"))!;

  console.log("1. Resposta perdida: a assinatura existe no gateway, mas não aqui");
  const perdida = await asaasProvider.createSubscription({
    orgId: org.id,
    planId: "flex",
    valueMonthly: contrato.recorrenteCents / 100,
    customer: { name: org.name, email: CARTAO.holderEmail, cpfCnpj: "11144477735" },
    method: "CREDIT_CARD",
    trialDays: 7,
    card: CARTAO,
  });
  check(perdida.ok && Boolean(perdida.subscriptionId), "assinatura criada no sandbox", perdida.subscriptionId);

  console.log("2. O cliente tenta de novo");
  const r = await comEscopo(org.id, () => contratarComCartao(org.id, CARTAO, CARTAO.holderEmail));
  const l = await ativas(org.id);
  const s = await db.subscription.findUnique({ where: { organizationId: org.id } });
  check(r.ok, "cadastro concluído", r.ok ? "" : r.error);
  check(l.length === 1 && l[0].id === perdida.subscriptionId, "UMA assinatura ativa no gateway, a mesma", l.map((x) => x.id));
  // Mesma conta do adaptador (dueDateISO): data UTC de hoje + 7.
  const sete = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  check(s?.trialEndsAt?.toISOString().slice(0, 10) === sete, "primeira cobrança mostrada = a que o gateway agendou (7 dias)", s?.trialEndsAt);
  check(s?.asaasSubscriptionId === perdida.subscriptionId && s?.cardLast4 === "2220" && s?.status === "trialing", "gravada aqui com o cartão", [s?.asaasSubscriptionId, s?.cardLast4, s?.status]);
  const clientes = await fetch(`https://api-sandbox.asaas.com/v3/customers?externalReference=${org.id}`, { headers: { access_token: chave, "User-Agent": "ENDURANCE" } }).then((x) => x.json());
  check(clientes.totalCount === 1, "um cliente só no gateway", clientes.totalCount);

  console.log("3. Troca de plano não deixa assinatura sobrando");
  await db.subscription.update({ where: { organizationId: org.id }, data: { paymentMethodAt: null } });
  const extra = await asaasProvider.createSubscription({
    orgId: org.id, planId: "starter", valueMonthly: 49.9,
    customer: { name: org.name, email: CARTAO.holderEmail, cpfCnpj: "11144477735" },
  });
  const t = await comEscopo(org.id, () => createExternalSubscription(org.id, "growth", CARTAO.holderEmail));
  const l2 = await ativas(org.id);
  check(t.ok && extra.ok && l2.length === 1 && l2[0].id !== perdida.subscriptionId && l2[0].id !== extra.subscriptionId, "checkout novo cancela a anterior E a não registrada", l2.map((x) => [x.id, x.valueCents]));
} catch (e) {
  falhas++;
  console.log((e as Error).stack);
} finally {
  for (const g of await ativas(org.id).catch(() => [])) await asaasProvider.cancelSubscription(g.id);
  const c = await fetch(`https://api-sandbox.asaas.com/v3/customers?externalReference=${org.id}`, { headers: { access_token: chave, "User-Agent": "ENDURANCE" } }).then((x) => x.json()).catch(() => ({ data: [] }));
  for (const x of c.data ?? []) await fetch(`https://api-sandbox.asaas.com/v3/customers/${x.id}`, { method: "DELETE", headers: { access_token: chave, "User-Agent": "ENDURANCE" } });
  await db.organization.delete({ where: { id: org.id } });
  await db.$disconnect();
  console.log(`\n${falhas ? `${falhas} FALHA(S)` : "0 falhas"} · sandbox e staging limpos`);
  process.exit(falhas ? 1 : 0);
}
