/**
 * VERIFICAÇÃO do dia das vendas no fuso de Brasília (BLOCKERS T5).
 *
 * Cria uma empresa ZZDIA no STAGING com duas vendas nas bordas do dia:
 *   - ontem 22:30 em Brasília (já é HOJE em UTC) → tem de cair em ONTEM;
 *   - hoje 00:30 em Brasília → HOJE.
 * e confere o painel de vendas (KPI de hoje e série diária). Tem de dar o
 * mesmo resultado com o processo em BRT ou em UTC (rode também com TZ=UTC).
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-dia-das-vendas.mts
 */
import { readFileSync } from "node:fs";

const host = (u: string) => (u.match(/@([^/:?]+)/) ?? [])[1] ?? "";
const alvo = host(process.env.DATABASE_URL ?? "");
let prod = "";
try {
  prod = host(
    readFileSync(".env", "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "",
  );
} catch {
  /* sem .env local */
}
if (!alvo || alvo === prod) {
  console.log(
    `ABORTADO: banco alvo (${alvo || "nenhum"}) é o do .env — produção.`,
  );
  process.exit(1);
}

const { prismaAdmin: db } = await import("../lib/db.ts");
const { getSalesSummary } = await import("../lib/endurance/sales-analytics.ts");
const { inicioDoDiaReal, dataDeHojeNaAgenda } =
  await import("../lib/endurance/scheduling.ts");

const falhas: string[] = [];
const check = (ok: boolean, d: string, x = "") => {
  console.log(`  ${ok ? "OK   " : "FALHA"} ${d}${x ? " :: " + x : ""}`);
  if (!ok) falhas.push(d);
};

const marca = Date.now();
const hoje0 = inicioDoDiaReal();
const ontem2230 = new Date(hoje0.getTime() - 90 * 60_000);
const hoje0030 = new Date(hoje0.getTime() + 30 * 60_000);
const org = await db.organization.create({
  data: {
    slug: `zzdia-${marca}`,
    name: "ZZDIA",
    niche: "mercado_varejo",
    nicheLabel: "x",
  },
});
try {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  console.log(`Banco: ${alvo} · fuso do processo: ${tz}`);
  await db.sale.create({
    data: {
      organizationId: org.id,
      token: `zzdia-a-${marca}`,
      total: "10.00",
      itemsCount: 1,
      createdAt: ontem2230,
    },
  });
  await db.sale.create({
    data: {
      organizationId: org.id,
      token: `zzdia-b-${marca}`,
      total: "25.00",
      itemsCount: 1,
      createdAt: hoje0030,
    },
  });

  const r = await getSalesSummary(org.id, 7);
  const hoje = dataDeHojeNaAgenda();
  const ontem = dataDeHojeNaAgenda(ontem2230);
  const dia = (d: string) => r.porDia.find((p) => p.date === d)?.total ?? -1;

  check(
    r.hojeVendas === 1 && r.hojeFaturamento === 25,
    "'hoje' conta só a venda das 00:30",
    `vendas=${r.hojeVendas} R$${r.hojeFaturamento}`,
  );
  check(dia(hoje) === 25, `série: R$ 25 em ${hoje}`, String(dia(hoje)));
  check(
    dia(ontem) === 10,
    `série: a venda das 22:30 fica em ${ontem}`,
    String(dia(ontem)),
  );
  check(
    r.faturamento === 35 && r.vendas === 2,
    "período de 7 dias tem as duas",
    `${r.vendas} / R$${r.faturamento}`,
  );
} catch (e) {
  falhas.push("exceção: " + (e as Error).message);
  console.log((e as Error).stack);
} finally {
  // Remove só a empresa criada acima (cascade leva as vendas).
  await db.organization.delete({ where: { id: org.id } });
  console.log(falhas.length ? `\n${falhas.length} FALHA(S)` : "\n0 falhas");
  await db.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
