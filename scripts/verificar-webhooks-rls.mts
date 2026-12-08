/**
 * VERIFICAÇÃO dos webhooks sem sessão (PIX e WhatsApp) com o RLS LIGADO.
 *
 * Os dois chegam sem empresa no contexto. Antes do conserto, sob DB_RLS=on:
 *   - o PIX pago virava "cobrança ausente" (a busca por providerRef via o
 *     client do app sem escopo devolvia nulo);
 *   - o status de entrega do WhatsApp parava de andar (updateMany alcançava 0).
 * Nenhum dos dois dava erro. Este script prova, no banco real e pelo papel
 * restrito, o defeito antigo E o conserto.
 *
 * Cria duas empresas ZZWH no STAGING e apaga tudo no fim, mesmo em falha.
 * Trava: aborta se o banco for o do `.env` (produção) ou se o RLS não estiver
 * ligado — sem RLS a prova não prova nada.
 *
 * Uso:
 *   DB_RLS=on npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-webhooks-rls.mts
 */
import { readFileSync } from "node:fs";

const say = (s = "") => console.log(s);
const host = (url: string) => (url.match(/@([^/:?]+)/) ?? [])[1] ?? "";

const alvo = host(process.env.DATABASE_URL ?? "");
let hostProducao = "";
try {
  const linha = readFileSync(".env", "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "";
  hostProducao = host(linha);
} catch {
  /* sem .env local */
}
if (!alvo || (hostProducao && alvo === hostProducao)) {
  say(`ABORTADO: o banco alvo (${alvo || "nenhum"}) é o do .env — produção.`);
  process.exit(1);
}
if (process.env.DB_RLS !== "on") {
  say("ABORTADO: rode com DB_RLS=on — sem o papel restrito não há o que provar.");
  process.exit(1);
}

const { prisma: app, prismaAdmin: dono } = await import("../lib/db.ts");
const { comEscopo } = await import("../lib/db-rls.ts");
const { getChargeByProviderRef } = await import("../lib/endurance/pix-service.ts");
const { updateMessageStatusByRef } = await import(
  "../lib/endurance/whatsapp-service.ts"
);

const falhas: string[] = [];
const check = (cond: boolean, desc: string, detalhe = "") => {
  say(`  ${cond ? "OK   " : "FALHA"} ${desc}${detalhe ? " :: " + detalhe : ""}`);
  if (!cond) falhas.push(desc);
};

const marca = Date.now();
const orgs: string[] = [];

async function novaOrg(sufixo: string) {
  const o = await dono.organization.create({
    data: {
      slug: `zzwh-${sufixo}-${marca}`,
      name: `ZZWH ${sufixo}`,
      niche: "mercado_varejo",
      nicheLabel: "Mercado / Varejo",
    },
  });
  orgs.push(o.id);
  return o.id;
}

try {
  say(`Banco: ${alvo} · RLS: LIGADO (papel restrito)`);
  const orgA = await novaOrg("a");
  const orgB = await novaOrg("b");

  // ── PIX ────────────────────────────────────────────────────────────────
  say("\nPIX");
  const ref = `zzwh-mp-${marca}`;
  const charge = await dono.pixCharge.create({
    data: {
      organizationId: orgA,
      token: `zzwh-tok-${marca}`,
      txid: `zzwh${marca}`,
      amount: "12.34",
      provider: "mercadopago",
      providerRef: ref,
    },
  });

  const antigo = await app.pixCharge.findFirst({ where: { providerRef: ref } });
  check(antigo === null, "defeito antigo reproduzido: client do app sem escopo não acha a cobrança");

  const achada = await getChargeByProviderRef(ref);
  check(achada?.id === charge.id, "getChargeByProviderRef acha a cobrança sem sessão");
  check(achada?.organizationId === orgA, "e diz de qual empresa ela é");

  const gravada = await comEscopo(orgA, () =>
    app.pixCharge.update({
      where: { id: charge.id },
      data: { status: "pago", paidAt: new Date() },
    }),
  );
  check(gravada.status === "pago", "no escopo da dona, o client do app grava a transição");

  let vazou = false;
  try {
    await comEscopo(orgB, () =>
      app.pixCharge.update({ where: { id: charge.id }, data: { status: "cancelado" } }),
    );
    vazou = true;
  } catch {
    /* esperado: a linha é invisível para a outra empresa */
  }
  const depois = await dono.pixCharge.findUnique({ where: { id: charge.id } });
  check(!vazou && depois?.status === "pago", "no escopo de OUTRA empresa a cobrança é intocável");

  // ── WhatsApp ───────────────────────────────────────────────────────────
  say("\nWhatsApp");
  const wa = (org: string, status: string, providerRef: string) =>
    dono.whatsAppMessage.create({
      data: { organizationId: org, toPhone: "5511999990000", status, provider: "meta", providerRef },
    });
  const refA = `zzwh-wamid-a-${marca}`;
  const refLida = `zzwh-wamid-lida-${marca}`;
  const refB = `zzwh-wamid-b-${marca}`;
  const mA = await wa(orgA, "enviado", refA);
  const mLida = await wa(orgA, "lido", refLida);
  const mB = await wa(orgB, "enviado", refB);

  const antigoWa = await app.whatsAppMessage.updateMany({
    where: { providerRef: refA },
    data: { status: "entregue" },
  });
  check(antigoWa.count === 0, "defeito antigo reproduzido: updateMany sem escopo alcança 0 linhas");

  const n = await updateMessageStatusByRef(refA, "entregue");
  const lidoA = await dono.whatsAppMessage.findUnique({ where: { id: mA.id } });
  check(n === 1 && lidoA?.status === "entregue", "status de entrega anda sob RLS", `alteradas=${n}`);

  const nLida = await updateMessageStatusByRef(refLida, "entregue");
  const lida = await dono.whatsAppMessage.findUnique({ where: { id: mLida.id } });
  check(nLida === 0 && lida?.status === "lido", "'entregue' atrasado não rebaixa mensagem lida");

  const intocada = await dono.whatsAppMessage.findUnique({ where: { id: mB.id } });
  check(intocada?.status === "enviado", "mensagem de outra empresa não muda");
} catch (e) {
  falhas.push("exceção: " + (e as Error).message);
  say("EXCEÇÃO: " + (e as Error).stack);
} finally {
  // Cascade leva PixCharge e WhatsAppMessage junto com a empresa.
  if (orgs.length) await dono.organization.deleteMany({ where: { id: { in: orgs } } });
  const sobras = await dono.organization.count({ where: { slug: { startsWith: "zzwh-" } } });
  say(`\nLimpeza: ${sobras === 0 ? "ok" : `${sobras} empresa(s) ZZWH sobrando`}`);
  say(falhas.length ? `\n${falhas.length} FALHA(S)` : "\n0 falhas");
  await dono.$disconnect();
  await app.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
