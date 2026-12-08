/**
 * Diz, em quatro linhas, se o RLS está ligado neste banco.
 *
 * Só LÊ catálogo do Postgres — não toca em dado, não escreve nada, e por isso
 * pode ser apontado para produção sem cerimônia. Existe porque as perguntas
 * "o papel restrito existe?", "quantas tabelas estão forçadas?" e "o app está
 * conectando como quem?" eram respondidas por consulta ad-hoc, e a resposta
 * errada aqui é a diferença entre estar protegido e ACHAR que está.
 *
 * Para os ataques de verdade (uma empresa tentando ler a outra), é
 * `scripts/check-rls.mts`, que precisa da conexão do papel restrito.
 *
 * Uso: npx tsx --conditions=react-server --env-file=.env scripts/estado-rls.mts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const say = (s = "") => console.log(s);

try {
  const url = new URL(process.env.DATABASE_URL ?? "postgres://?@?");
  say(`banco : ${url.hostname}`);
  say(`DATABASE_URL conecta como: ${url.username}`);
  say(`DATABASE_URL_RLS definida : ${process.env.DATABASE_URL_RLS ? "sim" : "não"}`);
  say(`DB_RLS                    : ${process.env.DB_RLS ?? "(ausente — app conecta como dono)"}`);
  say("");

  const papeis = await prisma.$queryRawUnsafe<
    { rolname: string; rolbypassrls: boolean; rolsuper: boolean }[]
  >(
    `SELECT rolname, rolbypassrls, rolsuper FROM pg_roles
      WHERE rolname IN ('endurance_app','neondb_owner') ORDER BY rolname`,
  );
  say("── papéis ──");
  if (papeis.length === 0) say("  nenhum dos dois existe");
  for (const p of papeis) {
    say(
      `  ${p.rolname}: bypassrls=${p.rolbypassrls} super=${p.rolsuper}` +
        (p.rolname === "endurance_app" && p.rolbypassrls
          ? "   ⚠️  o papel do app NÃO deveria ter BYPASSRLS"
          : ""),
    );
  }

  const [t] = await prisma.$queryRawUnsafe<
    { tabelas: number; com_rls: number; forcado: number }[]
  >(
    `SELECT count(*)::int AS tabelas,
            count(*) FILTER (WHERE relrowsecurity)::int AS com_rls,
            count(*) FILTER (WHERE relforcerowsecurity)::int AS forcado
       FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
      WHERE ns.nspname = 'endurance_main' AND c.relkind = 'r'`,
  );
  const [pol] = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'endurance_main'`,
  );
  const fn = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
      WHERE ns.nspname = 'endurance_main' AND p.proname = 'current_org'`,
  );

  say("");
  say("── isolamento ──");
  say(`  tabelas no schema      : ${t.tabelas}`);
  say(`  com RLS ligado         : ${t.com_rls}`);
  say(`  com RLS FORÇADO        : ${t.forcado}`);
  say(`  políticas              : ${pol.n}`);
  say(`  função current_org()   : ${Number(fn[0].n) > 0 ? "existe" : "NÃO existe"}`);
  say("");
  say(
    t.com_rls === 0
      ? "VEREDICTO: RLS NÃO está ligado. O isolamento depende só do código do app."
      : `VEREDICTO: RLS ligado em ${t.com_rls} de ${t.tabelas} tabelas.`,
  );
} catch (e) {
  say("FALHOU: " + (e instanceof Error ? e.message : String(e)));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
