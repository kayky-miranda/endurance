/**
 * VERIFICAÇÃO DE PONTA A PONTA da cobrança avulsa da fatura (1.9).
 *
 * Roda o caminho real, com o código real, contra STAGING + SANDBOX do Asaas:
 *   empresa Flex com cliente no gateway → venda no ciclo → fechamento →
 *   cobrança da parte avulsa → segunda tentativa (tem de ser recusada) →
 *   evento de pagamento pelo caminho do webhook → fatura paga, assinatura
 *   intocada.
 *
 * Cria dados ZZCOB no banco e um cliente + uma cobrança no sandbox, e APAGA
 * tudo no fim, mesmo em falha.
 *
 * Duas travas antes de qualquer escrita:
 *   - o banco NÃO pode ser o do `.env` (que é o de produção, ver DEPLOY.md);
 *   - o Asaas TEM de ser sandbox (chave `$aact_hmlg`), sem dinheiro real.
 *
 * Uso:
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-cobranca-avulsa.mts
 *
 * Com `DB_RLS=on` na frente, o código sob teste conecta pelo papel restrito
 * (endurance_app) e o script prova que fechamento e cobrança funcionam com o
 * isolamento do banco ligado.
 */
import { readFileSync } from "node:fs";

const say = (s = "") => console.log(s);
const host = (url: string) => (url.match(/@([^/:?]+)/) ?? [])[1] ?? "";

// ── travas ───────────────────────────────────────────────────────────────
const alvo = host(process.env.DATABASE_URL ?? "");
let hostProducao = "";
try {
  const linha = readFileSync(".env", "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "";
  hostProducao = host(linha);
} catch {
  /* sem .env local: não há com o que comparar */
}
if (!alvo || (hostProducao && alvo === hostProducao)) {
  say(`ABORTADO: o banco alvo (${alvo || "nenhum"}) é o do .env — produção.`);
  say("Rode com --env-file=.env.staging.local.");
  process.exit(1);
}
const chave = (process.env.ASAAS_API_KEY ?? "").replace(/^\\/, "");
if (process.env.ASAAS_ENV !== "sandbox" || !chave.startsWith("$aact_hmlg")) {
  say("ABORTADO: o Asaas não está em sandbox. Este script não fala com produção.");
  process.exit(1);
}
process.env.ASAAS_API_KEY = chave;
process.env.BILLING_CHARGE_INVOICES = "true";

// `prisma` aqui é o papel DONO: preparo, conferência e limpeza enxergam tudo
// com ou sem RLS. O código sob teste usa os clients dele, como em produção.
const { prisma: prismaApp, prismaAdmin: prisma } = await import("../lib/db.ts");
const { comEscopo } = await import("../lib/db-rls.ts");
const rls = process.env.DB_RLS === "on";
const { fecharCiclo } = await import("../lib/endurance/cycle-close.ts");
const { versaoVigente } = await import("../lib/endurance/plan-store.ts");
const { cobrarFatura, aplicarEventoDeFatura } = await import(
  "../lib/endurance/invoice-charge.ts"
);

const BASE = "https://api-sandbox.asaas.com/v3";
async function asaas(path: string, method: string, body?: unknown) {
  const r = await fetch(BASE + path, {
    method,
    headers: { access_token: chave, "Content-Type": "application/json", "User-Agent": "ENDURANCE" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
}

const falhas: string[] = [];
const check = (cond: boolean, desc: string, detalhe = "") => {
  say(`  ${cond ? "OK   " : "FALHA"} ${desc}${detalhe ? " :: " + detalhe : ""}`);
  if (!cond) falhas.push(desc);
};

let orgId = "";
let customerId = "";
let chargeId = "";
const DIA = 864e5;
const agora = new Date();

try {
  say(`Banco: ${alvo} · Asaas: sandbox · RLS: ${rls ? "LIGADO (papel restrito)" : "desligado"}`);

  // ── preparo ─────────────────────────────────────────────────────────────
  const flex = await versaoVigente("flex");
  if (!flex) throw new Error("Plano Flex sem versão vigente no banco alvo.");
  check(flex.condicoes.estrategia === "HYBRID", "Flex é híbrido (mensalidade + percentual)");

  const cli = await asaas("/customers", "POST", {
    name: "ZZCOB Mercado de Teste",
    cpfCnpj: "11222333000181",
    externalReference: "zzcob",
  });
  if (cli.status !== 200) throw new Error("Não criou cliente no sandbox: " + JSON.stringify(cli.json));
  customerId = cli.json.id;

  const inicio = new Date(agora.getTime() - 31 * DIA);
  const fim = new Date(agora.getTime() - 1 * DIA);
  const org = await prisma.organization.create({
    data: {
      slug: `zzcob-${Date.now()}`,
      name: "ZZCOB Mercado",
      niche: "mercado_varejo",
      nicheLabel: "Mercado / Varejo",
      subscription: {
        create: {
          plan: "flex",
          planVersionId: flex.planVersionId,
          status: "active",
          currentPeriodStart: inicio,
          currentPeriodEnd: fim,
          asaasCustomerId: customerId,
          // Simula assinatura recorrente no gateway: liga a regra de crédito
          // que não abate a mensalidade. Nada chama o gateway com este id.
          asaasSubscriptionId: "zzcob-sem-assinatura-real",
        },
      },
    },
  });
  orgId = org.id;
  // R$ 2.000 em vendas → 0,5% = R$ 10,00 de participação.
  await prisma.sale.create({
    data: {
      organizationId: orgId,
      token: `zzcob-${Date.now()}`,
      subtotal: 2000,
      total: 2000,
      itemsCount: 1,
      createdAt: new Date(agora.getTime() - 10 * DIA),
    },
  });
  say("  empresa ZZCOB pronta: Flex, R$ 2.000 vendidos no ciclo, cliente no sandbox");

  // ── 1. fechamento ───────────────────────────────────────────────────────
  say("\n── 1. fechamento do ciclo");
  if (rls) {
    // A prova do defeito do cron: sem escopo, o papel restrito NÃO enxerga a
    // assinatura vencida; o papel dono enxerga. A consulta antiga do cron era
    // a primeira; a nova é a segunda.
    const filtro = { where: { organizationId: orgId, currentPeriodEnd: { lte: agora } } };
    check(
      (await prismaApp.subscription.count(filtro)) === 0,
      "sem escopo, o papel restrito não vê a assinatura (o cron antigo não fecharia)",
    );
    check((await prisma.subscription.count(filtro)) === 1, "o papel dono vê (o cron novo encontra)");
  }
  // Como o cron faz agora: cada fechamento dentro do escopo da empresa.
  const f = await comEscopo(orgId, () => fecharCiclo(orgId, { em: agora }));
  if (!f.ok) throw new Error("Fechamento falhou: " + f.motivo);
  const fatura = f.fatura;
  const mensal = flex.condicoes.mensalidadeCents;
  check(fatura.totalCents === mensal + 1000, "total = mensalidade + R$ 10,00 de participação", String(fatura.totalCents));
  check(fatura.linhas.some((l) => l.kind === "participacao" && l.totalCents === 1000), "linha de participação de R$ 10,00");

  // ── 2. cobrança ─────────────────────────────────────────────────────────
  say("\n── 2. cobrança da parte avulsa");
  const c1 = await cobrarFatura(fatura.id);
  check(c1.status === "cobrada", "fatura cobrada", JSON.stringify(c1));
  if (c1.status === "cobrada") {
    chargeId = c1.chargeId;
    check(c1.valorCents === 1000, "cobrou SÓ a participação (R$ 10,00), não a mensalidade", String(c1.valorCents));
  }
  const gravada = await prisma.invoice.findUnique({ where: { id: fatura.id } });
  check(gravada?.gatewayChargeId === chargeId && !!chargeId, "id da cobrança gravado na fatura");
  check((gravada?.gatewayChargeUrl ?? "").startsWith("https://"), "link de pagamento gravado");
  check(gravada?.chargedCents === 1000, "valor enviado gravado", String(gravada?.chargedCents));

  const c2 = await cobrarFatura(fatura.id);
  check(c2.status === "ignorada" && c2.motivo === "ja_cobrada", "segunda tentativa recusada: já cobrada", JSON.stringify(c2));

  const noGateway = await asaas(`/payments?externalReference=${encodeURIComponent("invoice:" + fatura.id)}`, "GET");
  check(noGateway.json.totalCount === 1, "exatamente 1 cobrança no gateway para a fatura", String(noGateway.json.totalCount));
  check(noGateway.json.data?.[0]?.value === 10, "valor no gateway: R$ 10,00", String(noGateway.json.data?.[0]?.value));

  // ── 3. pagamento (caminho do webhook) ────────────────────────────────────
  say("\n── 3. evento de pagamento");
  const subAntes = await prisma.subscription.findUnique({ where: { organizationId: orgId } });
  const e1 = await aplicarEventoDeFatura(fatura.id, "PAYMENT_RECEIVED");
  check(e1.mudou, "pagamento marca a fatura como paga");
  const paga = await prisma.invoice.findUnique({ where: { id: fatura.id } });
  check(paga?.status === "paga" && !!paga.paidAt, "status paga, com data");
  const subDepois = await prisma.subscription.findUnique({ where: { organizationId: orgId } });
  check(
    subAntes?.currentPeriodStart.getTime() === subDepois?.currentPeriodStart.getTime() &&
      subAntes?.status === subDepois?.status,
    "assinatura INTOCADA: pagar a participação não renova o período",
  );
  const e2 = await aplicarEventoDeFatura(fatura.id, "PAYMENT_RECEIVED");
  check(!e2.mudou, "reentrega do evento não muda nada");
} catch (e) {
  say("\nEXCEÇÃO: " + (e instanceof Error ? (e.stack ?? e.message) : String(e)));
  falhas.push("exceção");
} finally {
  if (chargeId) await asaas(`/payments/${chargeId}`, "DELETE");
  if (customerId) await asaas(`/customers/${customerId}`, "DELETE");
  if (orgId) {
    try {
      await prisma.$executeRawUnsafe(`DELETE FROM "endurance_main"."Organization" WHERE id = $1`, orgId);
    } catch (e) {
      say("[limpeza] não removeu a empresa ZZCOB: " + (e as Error).message);
    }
  }
  say("\n[limpeza] empresa ZZCOB, cliente e cobrança do sandbox removidos");
  say(falhas.length ? `\n${falhas.length} FALHA(S)` : "\nCobrança avulsa íntegra: nenhuma falha.");
  await prisma.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
