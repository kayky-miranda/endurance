/**
 * Aplica prisma/rls/001-org-isolation.sql.
 *
 * Roda tudo dentro de UMA transação que se testa antes de confirmar. O medo
 * concreto: FORCE ROW LEVEL SECURITY tira a isenção que o dono da tabela tem.
 * Se BYPASSRLS não vencesse o FORCE, toda consulta de produção passaria a
 * devolver zero linhas — apagão total. Em vez de confiar na documentação, o
 * script lê dado real ainda dentro da transação e só faz COMMIT se o dado
 * continuar visível. Se sumir, lança e o Postgres desfaz tudo.
 */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const say = (s = "") => console.log(s);

const senha = process.env.RLS_ROLE_PASSWORD ?? randomBytes(24).toString("base64url");

try {
  say("── papel restrito ──────────────────────────");
  const existe = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT count(*) AS n FROM pg_roles WHERE rolname = 'endurance_app'`,
  );
  if (Number(existe[0].n) === 0) {
    await prisma.$executeRawUnsafe(
      `CREATE ROLE endurance_app LOGIN PASSWORD '${senha}' NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE`,
    );
    say("  criado endurance_app");
    say(`  SENHA (guarde agora, não é recuperável): ${senha}`);
  } else {
    say("  endurance_app já existe — senha preservada");
  }
  const attr = await prisma.$queryRawUnsafe(
    `SELECT rolbypassrls, rolsuper, rolcreaterole FROM pg_roles WHERE rolname='endurance_app'`,
  );
  say(`  atributos: ${JSON.stringify(attr)}`);

  say("\n── RLS (transação que se testa antes do commit) ──");
  const sql = readFileSync("prisma/rls/001-org-isolation.sql", "utf8");
  // Tira os comentários ANTES de fatiar. O cabeçalho não termina em ";", então
  // ele grudava no CREATE FUNCTION e o pedaço inteiro caía no filtro de
  // comentário — a função nunca era criada e toda política falhava depois.
  const stmts = sql
    .replace(/^\s*--.*$/gm, "")
    .split(/;\s*$/m)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!stmts[0]?.startsWith("CREATE OR REPLACE FUNCTION"))
    throw new Error("1o statement deveria ser current_org, veio: " + stmts[0]?.slice(0, 60));

  await prisma.$transaction(
    async (tx) => {
      for (const s of stmts) await tx.$executeRawUnsafe(s);

      // PROVA, ainda dentro da transação: o dono continua enxergando dado.
      const orgs = await tx.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM endurance_main."Organization"`,
      );
      const users = await tx.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM endurance_main."User"`,
      );
      say(`  visível para o dono após FORCE: ${orgs[0].n} orgs, ${users[0].n} usuários`);
      if (Number(orgs[0].n) === 0 || Number(users[0].n) === 0) {
        throw new Error(
          "ABORTADO: o FORCE cegou o papel dono. BYPASSRLS não venceu o FORCE — " +
            "desfazendo tudo. Nada foi alterado.",
        );
      }
      const comRls = await tx.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace
         WHERE ns.nspname='endurance_main' AND c.relrowsecurity`,
      );
      say(`  tabelas com RLS ligado: ${comRls[0].n}`);
    },
    { timeout: 120_000, maxWait: 30_000 },
  );

  say("\n  COMMIT feito.");

  const pol = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT count(*) AS n FROM pg_policies WHERE schemaname='endurance_main'`,
  );
  const semPolitica = await prisma.$queryRawUnsafe(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace
     WHERE ns.nspname='endurance_main' AND c.relkind='r' AND NOT c.relrowsecurity
     ORDER BY 1`,
  );
  say(`  políticas: ${pol[0].n}`);
  say(`  sem RLS (esperado: os 2 de token): ${JSON.stringify(semPolitica)}`);
} catch (e) {
  say("\nFALHOU: " + (e instanceof Error ? e.message : String(e)));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
