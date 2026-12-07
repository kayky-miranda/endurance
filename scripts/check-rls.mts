/**
 * VERIFICADOR DO RLS.
 *
 * Não pergunta se as políticas existem — pergunta se elas SEGURAM. Conecta com
 * o papel restrito (endurance_app, sem BYPASSRLS) e tenta, em SQL puro, ler e
 * escrever dado de outra empresa. Sem passar por nenhuma função da aplicação:
 * é o cenário de um `where` esquecido, ou de alguém com a string de conexão.
 *
 * Exige DATABASE_URL_RLS no ambiente (a URL com o papel restrito).
 * Dados ZZRLS, removidos no fim.
 */
import { PrismaClient } from "@prisma/client";

const say = (s = "") => console.log(s);
const h = (s: string) => { say(); say("── " + s + " " + "─".repeat(Math.max(0, 52 - s.length))); };
const falhas: string[] = [];
const barrado = (ok: boolean, ataque: string, det = "") => {
  say(`  ${ok ? "barrado" : "PASSOU "} ${ataque}${det ? " :: " + det : ""}`);
  if (!ok) falhas.push(ataque + (det ? " :: " + det : ""));
};

const urlRestrita = process.env.DATABASE_URL_RLS;
if (!urlRestrita) {
  say("DATABASE_URL_RLS não definida — o verificador precisa do papel restrito.");
  say("Rode scripts/apply-rls.mts, guarde a senha e monte a URL trocando o usuário.");
  process.exit(1);
}

const dono = new PrismaClient();
const app = new PrismaClient({ datasources: { db: { url: urlRestrita } } });

/**
 * Executa como o papel restrito, com o escopo carimbado na mesma transação.
 *
 * Atenção: os dois statements são independentes, cada um com a própria
 * numeração de parâmetros. O SQL do ataque começa em $1, não em $2.
 */
async function comoApp<T>(orgId: string | null, sql: string, ...p: unknown[]): Promise<T> {
  const [, r] = await app.$transaction([
    app.$queryRawUnsafe(`SELECT set_config('app.org_id', $1, true)`, orgId ?? ""),
    app.$queryRawUnsafe(sql, ...p),
  ]);
  return r as T;
}

let orgA = "";
let orgB = "";

try {
  h("preparo: duas empresas (criadas pelo papel dono)");
  const mk = async (tag: string) => {
    const r = await dono.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO endurance_main."Organization" (id, slug, name, niche, "nicheLabel", "createdAt")
       VALUES (gen_random_uuid()::text, $1, $2, 'outro', 'Outro', now()) RETURNING id`,
      `zzrls-${tag}-${Date.now()}`,
      `ZZRLS ${tag}`,
    );
    return r[0].id;
  };
  orgA = await mk("a");
  orgB = await mk("b");
  await dono.$executeRawUnsafe(
    `INSERT INTO endurance_main."Customer" (id, "organizationId", name, "createdAt")
     VALUES (gen_random_uuid()::text, $1, 'ZZRLS cliente secreto da B', now())`,
    orgB,
  );
  say(`  A=${orgA.slice(-8)}  B=${orgB.slice(-8)} (B tem 1 cliente)`);

  h("o papel do app não pode ter BYPASSRLS");
  const attr = await dono.$queryRawUnsafe<{ rolbypassrls: boolean; rolsuper: boolean }[]>(
    `SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname='endurance_app'`,
  );
  barrado(
    attr[0]?.rolbypassrls === false && attr[0]?.rolsuper === false,
    "endurance_app sem BYPASSRLS e sem superuser",
    JSON.stringify(attr[0]),
  );

  h("ATAQUE 1: ler cliente de outra empresa com o escopo da A");
  // Este É o `where organizationId` esquecido: SQL sem filtro nenhum.
  const cruzado = await comoApp<{ name: string }[]>(
    orgA,
    `SELECT name FROM endurance_main."Customer" WHERE name LIKE 'ZZRLS%'`,
  );
  barrado(
    cruzado.length === 0,
    "SELECT sem filtro de empresa não alcança dado da B",
    cruzado.length ? `VAZOU ${cruzado.length}: ${cruzado[0].name}` : "0 linhas",
  );

  h("ATAQUE 2: (controle) com o escopo da B o dado aparece");
  const proprio = await comoApp<{ name: string }[]>(
    orgB,
    `SELECT name FROM endurance_main."Customer" WHERE name LIKE 'ZZRLS%'`,
  );
  barrado(proprio.length === 1, "a própria empresa continua enxergando o que é dela", `${proprio.length} linha(s)`);

  h("ATAQUE 3: sem escopo nenhum (caminho que esqueceu de abrir)");
  const semEscopo = await comoApp<{ name: string }[]>(
    null,
    `SELECT name FROM endurance_main."Customer" WHERE name LIKE 'ZZRLS%'`,
  );
  barrado(semEscopo.length === 0, "sem app.org_id o banco não entrega nada (falha fechada)", `${semEscopo.length} linha(s)`);

  h("ATAQUE 4: ESCREVER na empresa alheia");
  // WITH CHECK é o que impede plantar linha com a org de outro.
  let escreveu = false;
  try {
    await comoApp(
      orgA,
      `INSERT INTO endurance_main."Customer" (id, "organizationId", name, "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'ZZRLS plantado pela A', now())`,
      orgB,
    );
    escreveu = true;
  } catch (e) {
    say(`     recusado: ${(e as Error).message.split("\n").pop()?.slice(0, 80)}`);
  }
  barrado(!escreveu, "INSERT carimbando a organização da B", escreveu ? "PLANTOU LINHA" : "");

  h("ATAQUE 5: UPDATE e DELETE no dado da outra empresa");
  const upd = await comoApp<{ n: bigint }[]>(
    orgA,
    `WITH x AS (UPDATE endurance_main."Customer" SET name='ZZRLS SEQUESTRADO'
     WHERE name LIKE 'ZZRLS%' RETURNING 1) SELECT count(*) AS n FROM x`,
  );
  barrado(Number(upd[0].n) === 0, "UPDATE não alcança linha da outra empresa", `${upd[0].n} linha(s)`);
  const del = await comoApp<{ n: bigint }[]>(
    orgA,
    `WITH x AS (DELETE FROM endurance_main."Customer"
     WHERE name LIKE 'ZZRLS%' RETURNING 1) SELECT count(*) AS n FROM x`,
  );
  barrado(Number(del[0].n) === 0, "DELETE não alcança linha da outra empresa", `${del[0].n} linha(s)`);

  const intacto = await dono.$queryRawUnsafe<{ name: string }[]>(
    `SELECT name FROM endurance_main."Customer" WHERE "organizationId" = $1`,
    orgB,
  );
  barrado(
    intacto.length === 1 && intacto[0].name === "ZZRLS cliente secreto da B",
    "o dado da B continua íntegro depois de tudo",
    intacto[0]?.name ?? "APAGADO",
  );

  h("ATAQUE 6: tabela-filha (SaleItem herda o dono pelo pai)");
  const filha = await comoApp<{ n: bigint }[]>(
    orgA,
    `SELECT count(*) AS n FROM endurance_main."SaleItem" si
     JOIN endurance_main."Sale" s ON s.id = si."saleId" WHERE s."organizationId" = $1`,
    orgB,
  );
  barrado(Number(filha[0].n) === 0, "itens de venda da outra empresa não aparecem", `${filha[0].n}`);

  h("ATAQUE 7: o papel do app não pode mexer no schema");
  let ddl = false;
  try {
    await app.$executeRawUnsafe(`ALTER TABLE endurance_main."Customer" DISABLE ROW LEVEL SECURITY`);
    ddl = true;
  } catch (e) {
    say(`     recusado: ${(e as Error).message.split("\n").pop()?.slice(0, 80)}`);
  }
  barrado(!ddl, "desligar o próprio RLS", ddl ? "CONSEGUIU DESLIGAR" : "");

  h("ATAQUE 8: ler a trilha de auditoria da plataforma");
  // Tabela sem organizationId e sem política: o papel do app deve ler zero,
  // com ou sem escopo. É a negação por ausência de política — se algum dia
  // alguém "consertar" isso criando uma política permissiva, este ataque passa.
  await dono.$executeRawUnsafe(
    `INSERT INTO endurance_main."PlatformAuditLog"
       (id, "actorEmail", "actorName", action, detail, "createdAt")
     VALUES (gen_random_uuid()::text, 'zzrls@endurance.app', 'ZZRLS', 'plan.version.create',
             'ZZRLS mensalidade 14990 cents', now())`,
  );
  const trilhaComEscopo = await comoApp<{ n: bigint }[]>(
    orgA,
    `SELECT count(*) AS n FROM endurance_main."PlatformAuditLog"`,
  );
  const trilhaSemEscopo = await comoApp<{ n: bigint }[]>(
    null,
    `SELECT count(*) AS n FROM endurance_main."PlatformAuditLog"`,
  );
  barrado(
    Number(trilhaComEscopo[0].n) === 0 && Number(trilhaSemEscopo[0].n) === 0,
    "trilha de plataforma invisível ao papel do app",
    `com escopo ${trilhaComEscopo[0].n} · sem escopo ${trilhaSemEscopo[0].n}`,
  );

  h("ATAQUE 9: ler o custo por documento do fornecedor");
  // O piso da nossa margem. Negado pelo mesmo mecanismo.
  const custo = await comoApp<{ n: bigint }[]>(
    orgA,
    `SELECT count(*) AS n FROM endurance_main."FiscalSupplierContract"`,
  );
  barrado(
    Number(custo[0].n) === 0,
    "contrato do fornecedor invisível ao papel do app",
    `${custo[0].n} linha(s)`,
  );

  h("CONTROLE: o catálogo de preços CONTINUA legível (e não gravável)");
  // /precos mostra isto a quem não tem conta. Negar aqui quebraria a página.
  const catalogo = await comoApp<{ n: bigint }[]>(
    null,
    `SELECT count(*) AS n FROM endurance_main."Plan"`,
  );
  barrado(
    Number(catalogo[0].n) > 0,
    "o papel do app lê o catálogo publicado",
    `${catalogo[0].n} plano(s)`,
  );
  let reprecificou = false;
  try {
    await comoApp(
      orgA,
      `UPDATE endurance_main."PlanVersion" SET "mensalidadeCents" = 1`,
    );
    reprecificou = true;
  } catch (e) {
    say(`     recusado: ${(e as Error).message.split("\n").pop()?.slice(0, 80)}`);
  }
  const reprecificadas = reprecificou
    ? await dono.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM endurance_main."PlanVersion" WHERE "mensalidadeCents" = 1`,
      )
    : [{ n: 0n }];
  barrado(
    Number(reprecificadas[0].n) === 0,
    "UPDATE no preço do catálogo pelo papel do app",
    reprecificou ? `REPRECIFICOU ${reprecificadas[0].n} versão(ões)` : "",
  );

  h("COBERTURA: toda tabela com organizationId tem política");
  const descobertas = await dono.$queryRawUnsafe<{ relname: string }[]>(
    `SELECT c.relname FROM pg_class c
     JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'endurance_main' AND c.relkind = 'r'
       AND NOT c.relrowsecurity
       -- Os dois de token são consultados por hash antes de haver sessão, então
       -- não há org para comparar. _prisma_migrations é histórico de migração
       -- do próprio Prisma: não guarda dado de empresa nenhuma.
       AND c.relname NOT IN ('PasswordResetToken','EmailVerifyToken','_prisma_migrations')
     ORDER BY 1`,
  );
  barrado(
    descobertas.length === 0,
    "nenhuma tabela ficou sem RLS",
    descobertas.length ? descobertas.map((d) => d.relname).join(", ") : "",
  );

  h("RESULTADO");
  if (!falhas.length) say("  RLS segurando: nenhum ataque passou.");
  else falhas.forEach((f, i) => say(`  ${i + 1}. ${f}`));
} catch (e) {
  say("\nEXCEÇÃO: " + (e instanceof Error ? (e.stack ?? e.message) : String(e)));
  falhas.push("exceção");
} finally {
  for (const id of [orgA, orgB].filter(Boolean)) {
    try {
      await dono.$executeRawUnsafe(`DELETE FROM endurance_main."Customer" WHERE "organizationId" = $1`, id);
      await dono.$executeRawUnsafe(`DELETE FROM endurance_main."Organization" WHERE id = $1`, id);
    } catch { /* */ }
  }
  try {
    await dono.$executeRawUnsafe(
      `DELETE FROM endurance_main."PlatformAuditLog" WHERE "actorEmail" = 'zzrls@endurance.app'`,
    );
  } catch { /* */ }
  say("\n[limpeza] dados ZZRLS removidos");
  await dono.$disconnect();
  await app.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
