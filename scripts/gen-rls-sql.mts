/**
 * Gera o SQL de RLS a partir do DMMF do Prisma.
 *
 * Por que gerar e não escrever à mão: são 78 tabelas. Uma lista manual é
 * exatamente o lugar onde uma tabela nova entra no schema e nunca ganha
 * política — o vazamento fica escondido atrás de um arquivo que "já foi
 * revisado". Aqui, tabela nova sem política faz o verificador falhar.
 *
 * Três formas de política:
 *   1. tem organizationId  -> compara direto com app.org_id
 *   2. tabela-filha        -> EXISTS no pai (o pai já tem RLS, então a
 *                             subconsulta também é filtrada: a checagem se
 *                             resolve sozinha)
 *   3. tabela sem dono     -> documentada e deixada de fora, com o motivo
 */
import { Prisma } from "@prisma/client";
import { writeFileSync } from "node:fs";

const SCHEMA = "endurance_main";
const ROLE = "endurance_app";

/**
 * Tabelas sem dono por natureza. Ficam FORA do RLS de propósito:
 * a consulta acontece antes de existir qualquer sessão, então não há
 * org para comparar. A defesa delas é a entropia do token e o hash.
 */
const SEM_DONO: Record<string, string> = {
  PasswordResetToken: "consultada por hash antes de haver sessão",
  EmailVerifyToken: "consultada por hash antes de haver sessão",
};

const models = Prisma.dmmf.datamodel.models;
const byName = new Map(models.map((m) => [m.name, m]));
const temOrg = (m: (typeof models)[number]) =>
  m.fields.some((f) => f.name === "organizationId");

/**
 * Cobertura por ponto-fixo. Um nível só não bastava: QuotationSupplierItem
 * pendura em QuotationSupplier, que também não tem organizationId — quem tem
 * é Quotation, dois saltos acima. Como o pai intermediário ganha política, o
 * EXISTS nele já sai filtrado e a checagem se propaga sozinha. O laço roda até
 * parar de crescer, então cadeia de qualquer profundidade fica coberta.
 */
const coberto = new Set<string>();
for (const m of models)
  if (!SEM_DONO[m.name] && (temOrg(m) || m.name === "Organization")) coberto.add(m.name);
const paiDe = (m: (typeof models)[number]) =>
  m.fields.find(
    (f) =>
      f.kind === "object" &&
      !f.isList &&
      f.relationFromFields?.length === 1 &&
      coberto.has(f.type),
  );
for (let mudou = true; mudou; ) {
  mudou = false;
  for (const m of models) {
    if (coberto.has(m.name) || SEM_DONO[m.name]) continue;
    if (paiDe(m)) { coberto.add(m.name); mudou = true; }
  }
}

const linhas: string[] = [];
const relato: string[] = [];
let diretas = 0, viaPai = 0, fora = 0;

for (const m of models) {
  if (SEM_DONO[m.name]) {
    relato.push(`  fora     ${m.name} :: ${SEM_DONO[m.name]}`);
    fora++;
    continue;
  }

  let cond: string | null = null;

  if (m.name === "Organization") {
    cond = `"id" = ${SCHEMA}.current_org()`;
  } else if (temOrg(m)) {
    cond = `"organizationId" = ${SCHEMA}.current_org()`;
    diretas++;
  } else {
    // Tabela-filha: procura uma relação para um pai que TENHA organizationId.
    const rel = paiDe(m);
    if (rel) {
      const fk = rel.relationFromFields![0];
      const pk = rel.relationToFields![0];
      cond = `EXISTS (SELECT 1 FROM ${SCHEMA}."${rel.type}" p WHERE p."${pk}" = "${fk}")`;
      relato.push(`  via pai  ${m.name} -> ${rel.type} (${fk})`);
      viaPai++;
    }
  }

  if (!cond) {
    relato.push(`  SEM COBERTURA  ${m.name}  <-- precisa de decisão`);
    continue;
  }

  const t = `${SCHEMA}."${m.name}"`;
  linhas.push(
    `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY;`,
    `DROP POLICY IF EXISTS org_isolation ON ${t};`,
    `CREATE POLICY org_isolation ON ${t} USING (${cond}) WITH CHECK (${cond});`,
    ``,
  );
}

const sql = `-- GERADO POR scripts/gen-rls-sql.mts — não editar à mão.
--
-- Isolamento multi-empresa no BANCO, não só na aplicação.
--
-- Fail-closed de propósito: sem app.org_id definido, current_org() devolve
-- NULL, a comparação vira NULL e a tabela responde zero linhas. Um caminho
-- que esqueça de abrir o escopo quebra na cara do desenvolvedor em vez de
-- devolver dado de outra empresa em silêncio.
--
-- O papel ${ROLE} NÃO tem BYPASSRLS e não é dono de nada. Migrações e
-- trabalhos que atravessam empresas de propósito (cron, webhook) continuam
-- usando o papel dono, que tem BYPASSRLS.

CREATE OR REPLACE FUNCTION ${SCHEMA}.current_org() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '') $$;

${linhas.join("\n")}
-- Privilégios do papel restrito. Sem DDL, sem ownership: só o CRUD.
GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${ROLE};
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${SCHEMA} TO ${ROLE};
GRANT EXECUTE ON FUNCTION ${SCHEMA}.current_org() TO ${ROLE};

-- Tabela criada por migração futura já nasce acessível ao papel do app
-- (mas NÃO nasce com política: o verificador acusa a falta).
ALTER DEFAULT PRIVILEGES IN SCHEMA ${SCHEMA}
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLE};
ALTER DEFAULT PRIVILEGES IN SCHEMA ${SCHEMA}
  GRANT USAGE, SELECT ON SEQUENCES TO ${ROLE};
`;

writeFileSync("prisma/rls/001-org-isolation.sql", sql);
console.log(relato.join("\n"));
console.log(`\ndiretas ${diretas} · via pai ${viaPai} · fora ${fora} · total ${models.length}`);
console.log("escrito: prisma/rls/001-org-isolation.sql");
