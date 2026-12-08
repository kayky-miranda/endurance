/**
 * VERIFICAÇÃO do arquivo de documento fiscal substituído (ABR-02, D59).
 *
 * Cenário real, no banco real, pelo papel restrito quando DB_RLS=on:
 *   venda com NFC-e CANCELADA → nova emissão na mesma venda → a cancelada tem
 *   de estar inteira no arquivo, a linha da venda com a nova, e a medição do
 *   ciclo não pode mais descontar a venda (ela continuou de pé).
 * E o isolamento: outra empresa não enxerga o arquivo; o papel do app sem
 * escopo também não.
 *
 * Cria duas empresas ZZARQ no STAGING e apaga tudo no fim, mesmo em falha.
 * Aborta se o banco for o do `.env` (produção).
 *
 * Uso:
 *   DB_RLS=on npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-arquivo-fiscal.mts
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
const rls = process.env.DB_RLS === "on";

const { prisma: app, prismaAdmin: dono } = await import("../lib/db.ts");
const { comEscopo } = await import("../lib/db-rls.ts");
const { gravarDocumentoFiscal } = await import("../lib/endurance/fiscal-archive.ts");
const { vendasElegiveis: medirVendasElegiveis } = await import("../lib/endurance/usage-metering.ts");

const falhas: string[] = [];
const check = (cond: boolean, desc: string, detalhe = "") => {
  say(`  ${cond ? "OK   " : "FALHA"} ${desc}${detalhe ? " :: " + detalhe : ""}`);
  if (!cond) falhas.push(desc);
};

const marca = Date.now();
const orgs: string[] = [];

try {
  say(`Banco: ${alvo} · RLS: ${rls ? "LIGADO (papel restrito)" : "desligado"}`);

  const politica = await dono.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT count(*) AS n FROM pg_policies WHERE schemaname='endurance_main' AND tablename='FiscalDocumentArchive'`,
  );
  check(Number(politica[0].n) === 1, "a tabela nasceu com a política de isolamento");

  const mk = async (s: string) => {
    const o = await dono.organization.create({
      data: { slug: `zzarq-${s}-${marca}`, name: `ZZARQ ${s}`, niche: "mercado_varejo", nicheLabel: "Mercado / Varejo" },
    });
    orgs.push(o.id);
    return o.id;
  };
  const orgA = await mk("a");
  const orgB = await mk("b");

  const venda = await dono.sale.create({
    data: { organizationId: orgA, token: `zzarq-${marca}`, total: "25.00", subtotal: "25.00", itemsCount: 1 },
  });
  const agora = new Date();
  const velha = await dono.fiscalDocument.create({
    data: {
      organizationId: orgA,
      saleId: venda.id,
      serie: 1,
      numero: 10,
      chave: `ZZARQVELHA${marca}`,
      status: "cancelada",
      ambiente: "2",
      protocolo: "PROTO-VELHO",
      xml: "<nfe>velha</nfe>",
      valorTotal: "25.00",
      motivoCancel: "erro de digitacao no item vendido",
      xmlUrlProvider: "https://provedor/velha.xml",
      dataCancel: agora,
    },
  });

  // Antes da reemissão a medição desconta a venda (nota cancelada no ciclo).
  const inicio = new Date(agora.getTime() - 864e5);
  const fim = new Date(agora.getTime() + 864e5);
  const medir = medirVendasElegiveis
    ? () => comEscopo(orgA, () => medirVendasElegiveis(orgA, inicio, fim))
    : null;
  const antes = medir ? await medir() : null;

  say("\nReemissão na mesma venda");
  const nova = await comEscopo(orgA, () =>
    gravarDocumentoFiscal(orgA, {
      where: { saleId: venda.id },
      create: {
        organizationId: orgA, saleId: venda.id, serie: 1, numero: 11,
        chave: `ZZARQNOVA${marca}`, status: "autorizada", ambiente: "2", valorTotal: "25.00",
      },
      update: {
        numero: 11, chave: `ZZARQNOVA${marca}`, status: "autorizada", protocolo: "PROTO-NOVO",
        xml: "<nfe>nova</nfe>", motivoCancel: "", dataCancel: null,
      },
    }),
  );
  check(nova.chave === `ZZARQNOVA${marca}` && nova.id === velha.id, "a linha da venda passa a ser a nova nota");

  const arq = await dono.fiscalDocumentArchive.findMany({ where: { saleId: venda.id } });
  check(arq.length === 1, "a cancelada está no arquivo", `linhas=${arq.length}`);
  const a = arq[0];
  check(
    a?.chave === velha.chave && a?.xml === "<nfe>velha</nfe>" && a?.protocolo === "PROTO-VELHO",
    "com chave, XML e protocolo originais",
  );
  check(
    a?.motivoCancel === velha.motivoCancel && a?.dataCancel?.getTime() === agora.getTime(),
    "com motivo e data do cancelamento",
  );
  check(a?.xmlUrlProvider === "https://provedor/velha.xml", "com o ponteiro do XML no provedor");
  check(a?.substituidoPorChave === `ZZARQNOVA${marca}` && a?.originalId === velha.id, "e aponta para quem a substituiu");

  if (medir && antes) {
    const depois = await medir();
    check(
      antes.canceladoCents === 2500 && depois.canceladoCents === 0,
      "a medição deixa de descontar a venda reemitida",
      `antes=${antes.canceladoCents} depois=${depois.canceladoCents}`,
    );
  } else {
    say("  (medição não verificada: função de medição não encontrada)");
  }

  say("\nIsolamento");
  const daB = await comEscopo(orgB, () => app.fiscalDocumentArchive.count({ where: { saleId: venda.id } }));
  check(rls ? daB === 0 : true, rls ? "outra empresa não enxerga o arquivo" : "(isolamento só é provado com DB_RLS=on)");
  if (rls) {
    const semEscopo = await app.fiscalDocumentArchive.count({ where: { saleId: venda.id } });
    check(semEscopo === 0, "o papel do app sem escopo não enxerga o arquivo");
    const daA = await comEscopo(orgA, () => app.fiscalDocumentArchive.count({ where: { saleId: venda.id } }));
    check(daA === 1, "a própria empresa enxerga");
  }
} catch (e) {
  falhas.push("exceção: " + (e as Error).message);
  say("EXCEÇÃO: " + (e as Error).stack);
} finally {
  if (orgs.length) await dono.organization.deleteMany({ where: { id: { in: orgs } } });
  const sobras = await dono.organization.count({ where: { slug: { startsWith: "zzarq-" } } });
  say(`\nLimpeza: ${sobras === 0 ? "ok" : `${sobras} empresa(s) ZZARQ sobrando`}`);
  say(falhas.length ? `\n${falhas.length} FALHA(S)` : "\n0 falhas");
  await dono.$disconnect();
  await app.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
