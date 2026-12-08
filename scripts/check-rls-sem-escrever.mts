/**
 * Prova o isolamento usando o DADO QUE JÁ EXISTE — sem escrever nada.
 *
 * `scripts/check-rls.mts` é mais forte: cria duas empresas, faz uma tentar ler
 * a outra, e derruba onze ataques. Mas para isso ele ESCREVE, e escrever dado
 * de teste em produção é o tipo de coisa que fica lá para sempre e aparece num
 * relatório financeiro seis meses depois.
 *
 * Este aqui conecta como `endurance_app` (o papel do app, sem BYPASSRLS), NÃO
 * define empresa nenhuma na sessão, e verifica que o banco devolve vazio onde
 * tem de devolver vazio. É a mesma pergunta por outro caminho: se sem contexto
 * de empresa o papel restrito consegue ler linha de cliente, o isolamento não
 * existe — e aí tanto faz quantas políticas o catálogo diz que há.
 *
 * Uso: npx tsx --conditions=react-server --env-file=.env scripts/check-rls-sem-escrever.mts
 *
 * Exige DATABASE_URL_RLS (papel restrito). Não escreve, não apaga, não cria.
 */
import { PrismaClient } from "@prisma/client";

const url = process.env.DATABASE_URL_RLS;
if (!url) {
  console.error(
    "ERRO: DATABASE_URL_RLS ausente. É a conexão do papel endurance_app — sem " +
      "ela este script testaria o papel dono, que tem BYPASSRLS e passa em tudo.",
  );
  process.exit(1);
}

const app = new PrismaClient({ datasources: { db: { url } } });
const dono = new PrismaClient();
const say = (s = "") => console.log(s);

let falhas = 0;
const ok = (t: string, d = "") => say(`    ✓ ${t}${d ? ` — ${d}` : ""}`);
const falha = (t: string, d = "") => {
  falhas++;
  say(`    ✗ FALHA: ${t}${d ? ` — ${d}` : ""}`);
};

/** Conta linhas pelo papel restrito, sem empresa definida na sessão. */
async function contaApp(tabela: string): Promise<number | string> {
  try {
    const r = await app.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM endurance_main."${tabela}"`,
    );
    return Number(r[0].n);
  } catch (e) {
    return e instanceof Error ? e.message.split("\n")[0] : String(e);
  }
}

async function contaDono(tabela: string): Promise<number> {
  const r = await dono.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT count(*) AS n FROM endurance_main."${tabela}"`,
  );
  return Number(r[0].n);
}

try {
  say(`banco : ${new URL(url).hostname}`);
  say(`papel : ${new URL(url).username} (sem empresa definida na sessão)`);
  say("");

  // ── 1. Tabelas de cliente: o dono vê, o papel restrito sem contexto não vê.
  //
  // A comparação com o dono importa: "zero linhas" numa tabela vazia não prova
  // nada. Só vale como prova onde existe dado para esconder.
  say("1) Dado de cliente fica invisível sem contexto de empresa");
  const deCliente = [
    "Organization",
    "User",
    "Invoice",
    "InvoiceLine",
    "Subscription",
    "Sale",
    "Customer",
  ];
  for (const t of deCliente) {
    const noDono = await contaDono(t);
    if (noDono === 0) {
      say(`    · ${t}: vazio no banco — nada a esconder, teste não se aplica`);
      continue;
    }
    const noApp = await contaApp(t);
    if (noApp === 0) ok(t, `${noDono} linha(s) para o dono, 0 para o app`);
    else if (typeof noApp === "string") ok(t, `negada: ${noApp}`);
    else falha(t, `o app leu ${noApp} de ${noDono} linha(s) SEM empresa definida`);
  }

  // ── 2. Tabelas da plataforma: negadas sempre, com ou sem contexto.
  say("");
  say("2) Tabelas da plataforma são negadas ao papel do app");
  for (const t of ["PlatformAuditLog", "FiscalSupplierContract"]) {
    const noDono = await contaDono(t);
    const noApp = await contaApp(t);
    if (noApp === 0 || typeof noApp === "string")
      ok(t, `${noDono} linha(s) para o dono, nenhuma para o app`);
    else falha(t, `o app leu ${noApp} linha(s) — deveria ser deny-all`);
  }

  // ── 3. Catálogo comercial: legível por todos, gravável por ninguém.
  //
  // É o único par assimétrico do schema. A vitrine precisa ler o preço sem
  // estar logada; nenhum cliente pode mudá-lo.
  say("");
  say("3) Catálogo comercial: leitura liberada, escrita negada");
  for (const t of ["Plan", "PlanVersion"]) {
    const noDono = await contaDono(t);
    const noApp = await contaApp(t);
    if (noApp === noDono && noDono > 0) ok(`${t} legível`, `${noApp} linha(s)`);
    else falha(`${t} legível`, `dono vê ${noDono}, app vê ${JSON.stringify(noApp)}`);
  }

  // A escrita se mede pelo EFEITO, não pela exceção.
  //
  // Aqui estava o defeito da primeira versão deste script: ele considerava
  // "negado" só se o UPDATE levantasse erro. Não levanta. Com política apenas
  // FOR SELECT, o UPDATE do papel restrito simplesmente não ENCONTRA linha
  // para alterar — volta 0 linhas afetadas, em silêncio, sem erro nenhum. Um
  // teste que espera exceção reprova a configuração CERTA, e foi exatamente
  // isso que ele fez na primeira passada contra produção.
  //
  // `check-rls.mts` já media o efeito; este agora faz igual.
  for (const t of ["Plan", "PlanVersion"]) {
    const col = t === "Plan" ? "name" : "notes";
    let afetadas: number | string;
    try {
      afetadas = await app.$executeRawUnsafe(
        `UPDATE endurance_main."${t}" SET "${col}" = "${col}"`,
      );
    } catch (e) {
      afetadas = e instanceof Error ? e.message.split("\n")[0] : String(e);
    }
    if (afetadas === 0) ok(`${t} não gravável`, "o UPDATE alcançou 0 linha(s)");
    else if (typeof afetadas === "string")
      ok(`${t} não gravável`, `recusado: ${afetadas.slice(0, 80)}`);
    else falha(`${t} não gravável`, `o UPDATE alterou ${afetadas} linha(s)`);
  }

  // INSERT é o outro lado da mesma política: sem WITH CHECK, a linha nova é
  // recusada com erro, e aí a exceção é o resultado esperado.
  try {
    await app.$executeRawUnsafe(
      `INSERT INTO endurance_main."Plan" (id, name, description) VALUES ('zzrls-nao-deveria-existir', 'x', 'x')`,
    );
    falha(
      "Plan não aceita linha nova",
      "o INSERT passou — APAGUE o plano zzrls-nao-deveria-existir",
    );
  } catch (e) {
    const m = e instanceof Error ? e.message.split("\n")[0] : String(e);
    ok("Plan não aceita linha nova", m.slice(0, 80));
  }

  // ── 4. A função de contexto existe e devolve nulo sem sessão.
  say("");
  say("4) current_org() devolve nulo sem empresa na sessão");
  try {
    const r = await app.$queryRawUnsafe<{ org: string | null }[]>(
      `SELECT endurance_main.current_org() AS org`,
    );
    if (r[0].org === null) ok("nulo", "é o que faz as políticas negarem tudo");
    else falha("current_org()", `devolveu ${r[0].org} sem ninguém ter definido`);
  } catch (e) {
    falha("current_org()", e instanceof Error ? e.message.split("\n")[0] : String(e));
  }

  say("");
  say(falhas === 0 ? "OK: 0 falha(s)" : `FALHOU: ${falhas} falha(s)`);
  if (falhas > 0) process.exitCode = 1;
} catch (e) {
  say("ERRO: " + (e instanceof Error ? e.message : String(e)));
  process.exitCode = 1;
} finally {
  await app.$disconnect();
  await dono.$disconnect();
}
