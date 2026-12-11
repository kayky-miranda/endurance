#!/usr/bin/env node
/**
 * Guarda dos comandos de banco do package.json (S4, auditoria de 10/12).
 *
 * Neste projeto o `.env` aponta para o banco de PRODUÇÃO, e o Prisma CLI o lê
 * sozinho. Sem esta guarda, `npm run db:push` reescrevia o esquema de produção
 * sem migração e `npm run db:migrate` (`migrate dev`) podia até ZERAR o banco.
 *
 * Regras:
 *   - `db push` e `migrate dev`: NUNCA contra o banco do .env (produção).
 *   - `migrate deploy` e `studio` contra produção: só com
 *     ALLOW_PRODUCTION_DB=1 explícito no comando (DEPLOY §7).
 *   - Staging: passe DATABASE_URL=... no processo (ou --env-file) e confira o
 *     host impresso antes de confirmar.
 *
 * Uso: node scripts/db-guard.mjs <args do prisma...>
 */
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

// Host normalizado: a conexão direta do Neon é o mesmo banco do pooler
// ("ep-x-pooler.região" ≡ "ep-x.região") — comparar cru deixaria a produção
// passar pela porta direta.
const host = (u) =>
  ((String(u ?? "").match(/@([^/:?]+)/) ?? [])[1] ?? "").replace("-pooler.", ".");
const doEnv = existsSync(".env")
  ? (readFileSync(".env", "utf8").match(/^DATABASE_URL=(.*)$/m)?.[1] ?? "").replace(/^"|"$/g, "")
  : "";
const alvo = process.env.DATABASE_URL || doEnv;
const prod = host(doEnv);
const ehProducao = Boolean(prod) && host(alvo) === prod;
const args = process.argv.slice(2);
const comando = args.slice(0, 2).join(" ");

console.log(`[db-guard] banco alvo: ${host(alvo) || "(nenhum)"}${ehProducao ? "  ← PRODUÇÃO (o do .env)" : ""}`);

if (ehProducao && (comando === "db push" || comando === "migrate dev")) {
  console.error(`[db-guard] RECUSADO: "prisma ${comando}" nunca roda contra produção.`);
  console.error("[db-guard] Para o staging: DATABASE_URL=<url do staging> npm run ...");
  process.exit(1);
}
if (ehProducao && process.env.ALLOW_PRODUCTION_DB !== "1") {
  console.error(`[db-guard] RECUSADO: "prisma ${comando}" contra PRODUÇÃO exige ALLOW_PRODUCTION_DB=1 no comando.`);
  process.exit(1);
}
const r = spawnSync("npx", ["prisma", ...args], { stdio: "inherit", shell: process.platform === "win32" });
process.exit(r.status ?? 1);
