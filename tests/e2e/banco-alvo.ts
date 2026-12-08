import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/**
 * Para qual banco a suíte E2E aponta — e a trava que impede que seja produção.
 *
 * A suíte CRIA organizações (signup real pela interface) e o teardown APAGA
 * toda organização cujo dono tenha e-mail @e2e.endurance.test. Antes desta
 * trava ela lia o `.env`, que neste projeto é o banco de PRODUÇÃO: um
 * `npm run test:e2e` escrevia e apagava em produção.
 *
 * Regra: carrega `.env.staging.local` (o staging) por cima do ambiente — sem
 * sobrescrever o que já veio no processo — e recusa se o banco resultante for
 * o mesmo host do `.env`. Para apontar para outro banco de teste, passe
 * `DATABASE_URL` no processo.
 */
const host = (url: string) => (url.match(/@([^/:?]+)/) ?? [])[1] ?? "";

function hostDoEnvDeProducao(raiz: string): string {
  const arq = path.join(raiz, ".env");
  if (!existsSync(arq)) return "";
  const linha = readFileSync(arq, "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "";
  return host(linha);
}

export function prepararBancoDeTeste(raiz = process.cwd()): string {
  const staging = path.join(raiz, ".env.staging.local");
  // loadEnvFile não sobrescreve variável que já está no processo.
  if (existsSync(staging)) process.loadEnvFile(staging);

  const alvo = host(process.env.DATABASE_URL ?? "");
  const producao = hostDoEnvDeProducao(raiz);
  if (!alvo)
    throw new Error(
      "E2E sem banco: defina DATABASE_URL ou crie .env.staging.local (ver AGENTS.md §2).",
    );
  if (producao && alvo === producao)
    throw new Error(
      `E2E recusado: o banco alvo (${alvo}) é o do .env — PRODUÇÃO. A suíte cria ` +
        "e apaga organizações. Use .env.staging.local ou passe DATABASE_URL de teste.",
    );
  return alvo;
}

/**
 * Chave do Asaas para a suíte — só se for de SANDBOX, senão "".
 *
 * Lida direto do `.env.staging.local`, sem passar pelo `process.env`: o
 * `loadEnvConfig` do Next expande `$aact_…` como se fosse variável e a deixa
 * VAZIA (o mesmo motivo de existir `ASAAS_API_KEY_B64`). Quem a repassa ao
 * servidor deve usar a forma base64.
 */
export function chaveAsaasDeSandbox(raiz = process.cwd()): string {
  const arq = path.join(raiz, ".env.staging.local");
  if (!existsSync(arq)) return "";
  const vars = parseEnv(readFileSync(arq, "utf8"));
  const k = (vars.ASAAS_API_KEY ?? "").replace(/^\\/, "");
  return vars.ASAAS_ENV === "sandbox" && k.startsWith("$aact_hmlg") ? k : "";
}
