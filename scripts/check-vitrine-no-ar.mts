// O que o VISITANTE vê é o que o banco diz? Ver BLOCKERS B10.
//
// Uso: SITE="https://endurance-erp.com.br" \
//      npx tsx --conditions=react-server --env-file=.env scripts/check-vitrine-no-ar.mts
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
  console.log('  SITE="https://endurance-erp.com.br" npx tsx --conditions=react-server --env-file=.env');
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

say("");
say("5) O JSON-LD da home anuncia o preço certo");
// É o que o Google indexa, e a home é ISR: um reajuste leva até 5 minutos
// para aparecer lá. Preço errado numa página que responde 200 e é relida por
// buscador vira resultado de busca errado, que sobrevive ao conserto. Por
// isso é verificação separada da de /precos.
let ofertas: { name?: string; price?: number | string }[] = [];
try {
  const r = await fetch(`${SITE}/?conferencia=${Date.now()}`, { cache: "no-store" });
  const home = await r.text();
  const blocos = [
    ...home.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g),
  ].map((m) => m[1]);
  for (const b of blocos) {
    const j = JSON.parse(b);
    const o = j.offers?.offers ?? j.offers;
    if (o) ofertas = ofertas.concat(o);
  }
  say(`      ${ofertas.map((o) => `${o.name} ${o.price}`).join(" · ") || "(sem oferta)"}`);
} catch (e) {
  ok(false, "não deu para ler o JSON-LD da home", (e as Error).message.slice(0, 120));
}

// O JSON-LD só anuncia preço FIXO: schema.org não expressa "mais 0,5% do
// faturamento", e meio preço é pior que preço nenhum. A comparação é, então,
// contra os planos sem parte variável.
const soFixos = doBanco.filter((p) => p.versions[0].percentualBps === 0);
const ausentes = soFixos.filter((p) => !ofertas.some((o) => o.name === p.name));
ok(
  ausentes.length === 0,
  "todo plano de preço fixo está no JSON-LD da home",
  ausentes.map((p) => p.name).join(", "),
);
const divergentes = soFixos.filter((p) => {
  const o = ofertas.find((x) => x.name === p.name);
  return o && Math.round(Number(o.price) * 100) !== p.versions[0].mensalidadeCents;
});
ok(
  divergentes.length === 0,
  "o preço anunciado bate com o do banco",
  divergentes
    .map((p) => {
      const o = ofertas.find((x) => x.name === p.name);
      return `${p.name}: anuncia ${o?.price}, banco ${(p.versions[0].mensalidadeCents / 100).toFixed(2)}`;
    })
    .join(" · "),
);
const comVariavel = doBanco.filter((p) => p.versions[0].percentualBps > 0);
const vazados = comVariavel.filter((p) => ofertas.some((o) => o.name === p.name));
ok(
  vazados.length === 0,
  "nenhum plano híbrido anuncia preço pela metade",
  vazados.map((p) => p.name).join(", "),
);


say("");
say("6) O site confirma de onde veio o catálogo");
// Fecha a volta: as seções acima inferem o recuo pelo SINTOMA (plano errado
// na página). Esta pergunta direto ao app. Só funciona quando o deployment
// no ar já traz o campo; se não trouxer, isto é aviso, não falha — a
// conferência não pode quebrar por causa da versão que está publicada.
try {
  const r = await fetch(`${SITE}/api/health`, { cache: "no-store" });
  const j = (await r.json()) as { catalogo?: string; version?: string };
  if (!j.catalogo) {
    say("  ! o deployment no ar ainda não reporta `catalogo` em /api/health");
    say(`    (versão ${j.version ?? "?"}) — as seções 3 a 5 seguem valendo`);
  } else {
    say(`      ${j.catalogo}`);
    ok(
      j.catalogo.startsWith("Do banco"),
      "o app diz que o catálogo veio do banco",
      j.catalogo.startsWith("Do banco") ? "" : j.catalogo,
    );
  }
} catch (e) {
  say(`  ! não deu para ler /api/health :: ${(e as Error).message.slice(0, 100)}`);
}


say(`\n${falhas === 0 ? "OK" : "FALHOU"}: ${falhas} falha(s)\n`);
await prisma.$disconnect();
process.exit(falhas === 0 ? 0 : 1);
