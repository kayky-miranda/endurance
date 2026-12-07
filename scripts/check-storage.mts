/**
 * Prova que o bucket aceita gravação — ida e volta, com objeto próprio.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * POR QUE ISTO EXISTE
 * ──────────────────────────────────────────────────────────────────────────
 *
 * `BLOCKERS.md` passou meses dizendo que faltava credencial de storage. As
 * variáveis `STORAGE_S3_*` estavam no Vercel de produção havia 148 dias. A
 * correção óbvia seria marcar o impedimento como resolvido — e seria o mesmo
 * erro de novo, de outro lado: **variável definida não é bucket funcionando.**
 * Chave revogada, bucket renomeado, endpoint de conta trocada, política sem
 * permissão de escrita: nenhuma dessas aparece numa lista de nomes de
 * variáveis, e todas se parecem exatamente com "configurado".
 *
 * Então este script pergunta ao bucket, não ao painel:
 *
 *   1. grava um objeto pequeno sob `diagnostico/`
 *   2. lê de volta e compara byte a byte
 *   3. apaga o que gravou
 *
 * Só apaga o objeto que ele mesmo criou, nesta execução, com nome que carrega
 * data e aleatório. Não lista, não varre, não toca em nada de cliente.
 *
 * Uso: npx tsx --env-file=.env scripts/check-storage.mts
 *
 * Sem as `STORAGE_S3_*` ele diz o que falta e sai com 1 — porque "não deu para
 * testar" não pode ser confundido com "passou".
 */
import { randomBytes } from "node:crypto";
import { isRemoteStorage, putObject, s3Request } from "../lib/storage.ts";

const say = (s = "") => console.log(s);

const ENDPOINT = process.env.STORAGE_S3_ENDPOINT;
const BUCKET = process.env.STORAGE_S3_BUCKET;
const REGION = process.env.STORAGE_S3_REGION || "auto";
const KEY = process.env.STORAGE_S3_ACCESS_KEY_ID;
const SECRET = process.env.STORAGE_S3_SECRET_ACCESS_KEY;

function faltando(): string[] {
  return Object.entries({
    STORAGE_S3_ENDPOINT: ENDPOINT,
    STORAGE_S3_BUCKET: BUCKET,
    STORAGE_S3_ACCESS_KEY_ID: KEY,
    STORAGE_S3_SECRET_ACCESS_KEY: SECRET,
  })
    .filter(([, v]) => !v)
    .map(([k]) => k);
}

/**
 * GET e DELETE passam pelo mesmo assinador que o PUT da aplicação usa.
 *
 * É de propósito: se o diagnóstico assinasse por conta própria, ele poderia
 * passar com uma assinatura que a aplicação não produz — ou reprovar um bucket
 * que a aplicação consegue usar. O que se quer saber é se o caminho REAL
 * funciona, então o caminho real é o que se exercita.
 */
const assinada = (metodo: "GET" | "DELETE", caminho: string) =>
  s3Request(metodo, caminho);

async function main() {
  const falta = faltando();
  if (falta.length > 0) {
    say("NÃO TESTÁVEL: faltam variáveis de storage.");
    for (const f of falta) say(`  · ${f}`);
    say("");
    say("Sem elas os arquivos vão para public/, que é efêmero no serverless:");
    say("desaparecem no deploy seguinte. Ver B5.");
    process.exitCode = 1;
    return;
  }

  let host = ENDPOINT!;
  try {
    host = new URL(ENDPOINT!).hostname;
  } catch {
    /* mantém o valor cru se não for URL */
  }
  say(`bucket : ${BUCKET} em ${host}`);
  say(`região : ${REGION}`);
  say(`remoto : ${isRemoteStorage() ? "sim" : "NÃO — lib/storage caiu no disco local"}`);
  say("");

  const marca = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}`;
  const caminho = `diagnostico/ida-e-volta-${marca}.txt`;
  const conteudo = Buffer.from(
    `check-storage ${marca}\nEste objeto é de diagnóstico e é apagado pelo próprio script.\n`,
    "utf8",
  );

  let falhas = 0;
  let gravou = false;

  // ── 1. Gravar
  try {
    const { url } = await putObject(caminho, conteudo, "text/plain");
    gravou = true;
    say(`1) gravação  ✓  ${url}`);
  } catch (e) {
    falhas++;
    say(`1) gravação  ✗  ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 2. Ler de volta e comparar
  if (gravou) {
    try {
      const r = await assinada("GET", caminho);
      if (!r.ok) {
        falhas++;
        say(`2) leitura   ✗  HTTP ${r.status}`);
      } else {
        const volta = Buffer.from(await r.arrayBuffer());
        if (volta.equals(conteudo)) say("2) leitura   ✓  byte a byte idêntico");
        else {
          falhas++;
          say(`2) leitura   ✗  voltou ${volta.length} bytes, gravei ${conteudo.length}`);
        }
      }
    } catch (e) {
      falhas++;
      say(`2) leitura   ✗  ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── 3. Apagar o que este script criou
  //
  // Importa tanto quanto gravar: um bucket que aceita escrita e não aceita
  // remoção acumula lixo de diagnóstico para sempre, e aí o próprio teste
  // passa a ser um problema operacional.
  if (gravou) {
    try {
      const r = await assinada("DELETE", caminho);
      if (r.ok || r.status === 204) say("3) remoção   ✓  objeto de teste apagado");
      else {
        falhas++;
        say(`3) remoção   ✗  HTTP ${r.status} — APAGUE À MÃO: ${caminho}`);
      }
    } catch (e) {
      falhas++;
      say(`3) remoção   ✗  ${e instanceof Error ? e.message : String(e)} — APAGUE À MÃO: ${caminho}`);
    }
  }

  say("");
  say(
    falhas === 0
      ? "OK: o bucket grava, devolve e apaga. Storage durável CONFIRMADO."
      : `FALHOU: ${falhas} etapa(s). As variáveis existem, o bucket não respondeu como deveria.`,
  );
  if (falhas > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
