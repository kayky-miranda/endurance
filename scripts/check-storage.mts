/**
 * Prova que o bucket aceita gravação — ida e volta, com objeto próprio.
 *
 * `BLOCKERS.md` passou meses dizendo que faltava credencial de storage, e as
 * variáveis `STORAGE_S3_*` estavam no Vercel havia 148 dias. Marcar como
 * resolvido seria o mesmo erro do outro lado: **variável definida não é bucket
 * funcionando.** Então isto pergunta ao bucket, não ao painel: grava um objeto
 * pequeno sob `diagnostico/`, lê de volta byte a byte e apaga o que gravou.
 *
 * A lógica mora em `lib/storage-check.ts`, compartilhada com o cron
 * `/api/cron/storage-check` — que roda onde as credenciais existem (a Vercel
 * não devolve variáveis sensíveis em `vercel env pull`). Este script é para
 * quem tem as `STORAGE_S3_*` em mãos.
 *
 * Uso: npx tsx --conditions=react-server --env-file=<arquivo com STORAGE_S3_*> scripts/check-storage.mts
 *
 * Sem as variáveis ele diz o que falta e sai com 1 — "não deu para testar" não
 * pode ser confundido com "passou".
 */
import { verificarStorage } from "../lib/storage-check.ts";

const say = (s = "") => console.log(s);

const r = await verificarStorage();

if (!r.testavel) {
  say("NÃO TESTÁVEL: faltam variáveis de storage.");
  for (const f of r.faltando) say(`  · ${f}`);
  say("");
  say("Sem elas os arquivos vão para public/, que é efêmero no serverless:");
  say("desaparecem no deploy seguinte. Ver B5.");
  process.exit(1);
}

say(`bucket : ${process.env.STORAGE_S3_BUCKET}`);
say("");
const nome = { gravacao: "1) gravação", leitura: "2) leitura ", remocao: "3) remoção " };
for (const e of r.etapas) say(`${nome[e.etapa]}  ${e.ok ? "✓" : "✗"}  ${e.detalhe}`);
say("");
say(
  r.ok
    ? "OK: o bucket grava, devolve e apaga. Storage durável CONFIRMADO."
    : "FALHOU: as variáveis existem, o bucket não respondeu como deveria.",
);
process.exit(r.ok ? 0 : 1);
