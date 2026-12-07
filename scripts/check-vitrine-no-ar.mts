// O que o VISITANTE vê é o que o banco diz? Ver BLOCKERS B10.
//
// Uso: SITE="https://endurance-erp.com.br" \
//      npx tsx --env-file=.env scripts/check-vitrine-no-ar.mts
//
// SOMENTE LEITURA: um GET público em /precos e consultas de leitura no banco
// apontado por DATABASE_URL. Não escreve em lugar nenhum.
//
// Por que existe. A vitrine cai no catálogo TypeScript quando o banco não
// responde pelo catálogo, e cai EM SILÊNCIO, de propósito: página de preços
// no ar vale mais que erro 500. O efeito colateral é que o site pode vender
// a tabela de preços ERRADA respondendo 200, sem nada em log nenhum.
//
// Foi o que aconteceu em 07/12/2026: migração aplicada, seed confirmado,
// check-catalogo com 0 falhas contra o banco de produção — e /precos
// servindo os planos legados.
//
// Este script compara os dois lados. É o único que pergunta ao SITE, não ao
// banco, e por isso é o que fecha a volta depois de um deploy.
import { prismaAdmin as prisma } from "@/lib/db";

const SITE = (process.env.SITE ?? "").replace(/\/$/, "");
if (!SITE) {
  console.log("SITE ausente. Exemplo:");
  console.log('  SITE="https://endurance-erp.com.br" npx tsx --env-file=.env');
  console.log("    scripts/check-vitrine-no-ar.mts");
  process.exit(1);
}

const say = (s = "") => console.log(s);
let falhas = 0;
const ok = (cond: boolean, msg: string, det = "") => {
  say(`  ${cond ? "✓" : "✗"} ${msg}${det ? " :: " + det : ""}`);
  if (!cond) falhas++;
};

say(`site  : ${SITE}`);
say(`banco : ${(process.env.DATABASE_URL ?? "").replace(/.*@/, "").replace(/\/.*/, "")}`);

// ---- o que o banco publica -------------------------------------------------
const agora = new Date();
const publicados = await prisma.plan.findMany({
  where: { status: "active" },
  orderBy: { rank: "asc" },
  include: {
    versions: {
      where: {
        effectiveFrom: { lte: agora },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: agora } }],
      },
      orderBy: { version: "desc" },
      take: 1,
    },
  },
});
const doBanco = publicados.filter((p) => p.versions.length > 0);
const naoPublicados = await prisma.plan.findMany({
  where: { status: { not: "active" } },
  select: { name: true, status: true },
});

say("\n1) O que o banco publica");
ok(doBanco.length > 0, `${doBanco.length} plano(s) com versão vigente`);
for (const p of doBanco)
  say(`      ${p.name} · ${(p.versions[0].mensalidadeCents / 100).toFixed(2)}`);

// ---- o que o site serve ----------------------------------------------------
say("\n2) O que o site serve em /precos");
let html = "";
try {
  const r = await fetch(`${SITE}/precos?conferencia=${Date.now()}`, {
    cache: "no-store",
    headers: { "user-agent": "endurance-check-vitrine" },
  });
  ok(r.ok, `HTTP ${r.status}`);
  html = await r.text();
  say(`      ${html.length} bytes · x-vercel-cache=${r.headers.get("x-vercel-cache") ?? "—"}`);
} catch (e) {
  ok(false, "não deu para buscar /precos", (e as Error).message.slice(0, 120));
}

const citado = (nome: string) =>
  html.includes(`>${nome}<`) || html.includes(`${nome}</`);

say("\n3) Os dois lados batem?");
const faltando = doBanco.filter((p) => !citado(p.name));
ok(
  faltando.length === 0,
  "todo plano publicado aparece na página",
  faltando.map((p) => p.name).join(", "),
);

// Um plano NÃO publicado aparecendo é o sintoma do recuo: a página está
// servindo o catálogo do código, não o do banco.
const intrusos = naoPublicados.filter((p) => citado(p.name));
ok(
  intrusos.length === 0,
  "nenhum plano fora do catálogo publicado aparece na página",
  intrusos.map((p) => `${p.name} (${p.status})`).join(", "),
);

if (faltando.length > 0 && intrusos.length > 0)
  say(
    "\n  DIAGNÓSTICO: a página está no RECUO ao catálogo TypeScript.\n" +
      "  O banco conferido aqui não é o que o site lê, ou a consulta do\n" +
      "  catálogo falha no runtime. Ver BLOCKERS B10 e /api/health (campo\n" +
      "  `catalogo`), que diz de onde a vitrine veio.",
  );

// ---- o preço, não só o nome ------------------------------------------------
say("\n4) O preço na página é o preço do banco");
const brl = (c: number) =>
  (c / 100).toFixed(2).replace(".", ",");
const precoErrado = doBanco.filter((p) => !html.includes(brl(p.versions[0].mensalidadeCents)));
ok(
  precoErrado.length === 0,
  "toda mensalidade publicada aparece na página",
  precoErrado.map((p) => `${p.name} R$ ${brl(p.versions[0].mensalidadeCents)}`).join(", "),
);

say(`\n${falhas === 0 ? "OK" : "FALHOU"}: ${falhas} falha(s)\n`);
await prisma.$disconnect();
process.exit(falhas === 0 ? 0 : 1);
