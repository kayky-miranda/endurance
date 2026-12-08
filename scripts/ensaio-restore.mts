// Ensaio de restore: confere que um branch restaurado SERVE. Ver BACKUP.md.
//
// Uso: RESTORE_URL="postgresql://…branch-restaurado…" \
//      npx tsx --conditions=react-server --env-file=.env scripts/ensaio-restore.mts
//
// Backup que nunca foi restaurado não é backup, e restore que ninguém
// conferiu não é restore. Este script responde, sobre o branch restaurado:
//
//   1. as migrações estão todas aplicadas, ou o schema está defasado?
//   2. as tabelas que doem estão POVOADAS, ou veio um banco vazio?
//   3. até que instante o restore alcança — o RPO real, em horas;
//   4. o catálogo comercial resolve, ou os clientes ficariam sem preço?
//   5. quanto falta em relação à origem, tabela a tabela — só quando
//      ORIGEM_URL for passada DE PROPÓSITO. A comparação pressupõe que o
//      branch restaurado SAIU daquela origem; contra outro banco qualquer os
//      números não querem dizer nada.
//
// SOMENTE LEITURA nos dois bancos. Não cria, não apaga, não promove branch.
//
// RECUSA-SE a rodar se RESTORE_URL apontar para o mesmo endpoint de
// DATABASE_URL ou de ORIGEM_URL — o pooler conta como o mesmo endpoint. Um
// ensaio que por engano mira o banco vivo é exatamente o desastre que ele
// existe para prevenir, e conferir a origem contra ela mesma passa sempre.
import { PrismaClient } from "@prisma/client";
import { readdirSync } from "node:fs";

const say = (s = "") => console.log(s);
const h = (s: string) =>
  say("\n── " + s + " " + "─".repeat(Math.max(0, 54 - s.length)));

const falhas: string[] = [];
const avisos: string[] = [];
const ok = (cond: boolean, msg: string, det = "") => {
  say(`  ${cond ? "✓" : "✗"} ${msg}${det ? " :: " + det : ""}`);
  if (!cond) falhas.push(msg + (det ? " :: " + det : ""));
};
const avisar = (msg: string) => {
  avisos.push(msg);
  say(`  ! ${msg}`);
};

/** Host sem a porta e sem o sufixo `-pooler`: o pooler é o MESMO banco. */
function endpoint(url: string): string {
  const host = url.replace(/^[a-z]+:\/\/[^@]*@/, "").replace(/[/:?].*$/, "");
  return host.replace("-pooler", "");
}

const RESTORE = process.env.RESTORE_URL;

/**
 * A comparação com a origem é OPT-IN, em variável própria.
 *
 * Não se usa `DATABASE_URL` para isso: o Prisma carrega o `.env` sozinho, e
 * num repositório cujo `.env` é o de PRODUÇÃO a comparação sairia contra
 * produção sem ninguém ter pedido. São só `count(*)`, mas "sem ninguém ter
 * pedido" é o que importa.
 */
const ORIGEM = process.env.ORIGEM_URL;

/** Usada só para RECUSAR o ensaio, nunca para ler dado. */
const AMBIENTE = process.env.DATABASE_URL;

if (!RESTORE) {
  say("RESTORE_URL ausente.");
  say("");
  say("  Crie o branch no Neon (Branches → Restore → escolha o instante),");
  say("  copie a connection string DELE e rode:");
  say("");
  say('    RESTORE_URL="postgresql://…" npx tsx --conditions=react-server --env-file=.env \\');
  say("      scripts/ensaio-restore.mts");
  process.exit(1);
}
const colide = [AMBIENTE, ORIGEM].find(
    (u) => u && endpoint(u) === endpoint(RESTORE),
);
if (colide) {
  say("RECUSADO: RESTORE_URL aponta para o mesmo endpoint do banco vivo");
  say(`  (${endpoint(colide)})`);
  say("");
  say("  O ensaio é sobre um BRANCH restaurado, não sobre o banco vivo.");
  say("  Conferir a origem contra ela mesma passaria sempre, e é assim que");
  say("  um restore quebrado chega ao dia do incidente sem ninguém saber.");
  process.exit(1);
}

say(
  `origem    : ${ORIGEM ? endpoint(ORIGEM) : "(ORIGEM_URL não passada — sem comparação)"}`,
);
say(`restaurado: ${endpoint(RESTORE)}`);

const restaurado = new PrismaClient({ datasources: { db: { url: RESTORE } } });
const origem = ORIGEM ? new PrismaClient() : null;

/**
 * As tabelas que doem. Não é a lista inteira de propósito: um ensaio que
 * compara 83 tabelas vira um relatório que ninguém lê, e o que importa é se
 * o dinheiro, o fiscal e o acesso voltaram.
 */
const CRITICAS = [
  "Organization",
  "User",
  "Subscription",
  "Invoice",
  "Sale",
  "Product",
  "FiscalDocument",
  "FinancialEntry",
] as const;

try {
  h("1. migrações aplicadas");
  const noDisco = readdirSync("prisma/migrations", { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const aplicadas = await restaurado.$queryRawUnsafe<
    { migration_name: string; finished_at: Date | null }[]
  >(
    `SELECT migration_name, finished_at FROM endurance_main."_prisma_migrations"
     ORDER BY migration_name`,
  );
  const nomes = new Set(aplicadas.filter((m) => m.finished_at).map((m) => m.migration_name));
  const faltando = noDisco.filter((n) => !nomes.has(n));
  ok(
    faltando.length === 0,
    `${nomes.size} de ${noDisco.length} migrações aplicadas`,
    faltando.length ? `faltam ${faltando.join(", ")}` : "",
  );

  h("2. tabelas críticas povoadas");
  const contar = async (p: PrismaClient, tabela: string) => {
    const r = await p.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM endurance_main."${tabela}"`,
    );
    return Number(r[0].n);
  };
  const contagens: Record<string, { restaurado: number; origem: number | null }> = {};
  for (const t of CRITICAS) {
    const r = await contar(restaurado, t);
    const o = origem ? await contar(origem, t) : null;
    contagens[t] = { restaurado: r, origem: o };
  }
  const vazias = CRITICAS.filter((t) => contagens[t].restaurado === 0);
  ok(
    vazias.length === 0,
    "nenhuma tabela crítica voltou vazia",
    vazias.length ? vazias.join(", ") : "",
  );
  for (const t of CRITICAS) {
    const { restaurado: r, origem: o } = contagens[t];
    say(
      `      ${t.padEnd(16)} ${String(r).padStart(7)}` +
        (o === null ? "" : `   origem ${String(o).padStart(7)}   Δ ${o - r}`),
    );
  }

  h("3. até quando o restore alcança (RPO real)");
  const ultima = await restaurado.$queryRawUnsafe<{ t: Date | null }[]>(
    `SELECT max(x) AS t FROM (
       SELECT max("createdAt") AS x FROM endurance_main."Sale"
       UNION ALL SELECT max("issuedAt") FROM endurance_main."Invoice"
       UNION ALL SELECT max("createdAt") FROM endurance_main."ActivityLog"
     ) s`,
  );
  const instante = ultima[0]?.t;
  if (!instante) {
    ok(false, "nenhum registro datado no branch restaurado");
  } else {
    const horas = (Date.now() - instante.getTime()) / 3_600_000;
    say(`      registro mais recente: ${instante.toISOString()}`);
    ok(true, `restore alcança até ${horas.toFixed(1)}h atrás`);
    if (horas > 24)
      avisar(
        `mais de 24h de defasagem: se este fosse o restore de um incidente, ` +
          `esse é o tamanho do buraco que ficaria`,
      );
  }

  h("4. o catálogo comercial resolve no branch restaurado");
  const agora = new Date();
  const publicados = await restaurado.$queryRawUnsafe<
    { id: string; versoes: bigint }[]
  >(
    `SELECT p.id, count(v.id) AS versoes
       FROM endurance_main."Plan" p
       LEFT JOIN endurance_main."PlanVersion" v
         ON v."planId" = p.id
        AND v."effectiveFrom" <= $1
        AND (v."effectiveTo" IS NULL OR v."effectiveTo" > $1)
      WHERE p.status = 'active'
      GROUP BY p.id ORDER BY p.id`,
    agora,
  );
  const semPreco = publicados.filter((p) => Number(p.versoes) === 0);
  ok(
    publicados.length > 0,
    `${publicados.length} plano(s) publicado(s)`,
    publicados.length === 0 ? "ninguém teria o que contratar" : "",
  );
  ok(
    semPreco.length === 0,
    "todo plano publicado tem versão vigente",
    semPreco.map((p) => p.id).join(", "),
  );

  if (origem) {
    h("5. diferença em relação à origem");
    // Alguma diferença é NORMAL: o restore é de um instante anterior e a
    // origem continuou recebendo escrita. O que não é normal é a diferença
    // ser enorme numa tabela e zero em outra — sinal de restore parcial.
    const difs = CRITICAS.map((t) => ({
      t,
      falta: (contagens[t].origem ?? 0) - contagens[t].restaurado,
      pct:
        contagens[t].origem
          ? ((contagens[t].origem! - contagens[t].restaurado) /
              contagens[t].origem!) *
            100
          : 0,
    }));
    const graves = difs.filter((d) => d.pct > 10);
    ok(
      graves.length === 0,
      "nenhuma tabela crítica perdeu mais de 10% das linhas",
      graves.map((d) => `${d.t} −${d.pct.toFixed(0)}%`).join(", "),
    );
    const sobrando = difs.filter((d) => d.falta < 0);
    for (const d of sobrando)
      avisar(
        `${d.t} tem MAIS linhas no restaurado (${-d.falta}) que na origem — ` +
          `confira se a origem não sofreu a perda que se está investigando`,
      );
  }

  h("VEREDICTO");
  if (falhas.length === 0) {
    say("  O branch restaurado serve.");
    if (avisos.length) say(`  ${avisos.length} aviso(s) acima.`);
    say("");
    say("  Próximo passo do runbook: apontar DATABASE_URL para este branch");
    say("  (ou promovê-lo a primary) e redeployar. Ver BACKUP.md.");
  } else {
    say("  NÃO corte para este branch. Pendências:");
    falhas.forEach((f, i) => say(`  ${i + 1}. ${f}`));
  }
} catch (e) {
  say("\nEXCEÇÃO: " + (e instanceof Error ? (e.stack ?? e.message) : String(e)));
  falhas.push("exceção");
} finally {
  await restaurado.$disconnect();
  await origem?.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
