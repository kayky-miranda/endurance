import "server-only";
import { randomBytes } from "node:crypto";
import { isRemoteStorage, putObject, s3Request } from "@/lib/storage";

/**
 * Prova que o bucket aceita gravação — ida e volta, com objeto próprio.
 *
 * Variável definida não é bucket funcionando: chave revogada, bucket
 * renomeado, endpoint de outra conta, política sem escrita — nenhuma dessas
 * aparece numa lista de variáveis (B5). Então pergunta-se ao bucket:
 *
 *   1. grava um objeto pequeno sob `diagnostico/`
 *   2. lê de volta e compara byte a byte
 *   3. apaga o que gravou
 *
 * Só toca no objeto desta execução, com nome carimbado por data e aleatório.
 * Não lista, não varre, não toca em nada de cliente.
 *
 * Passa pelo MESMO assinador que a aplicação usa (`putObject`/`s3Request`): um
 * diagnóstico que assinasse por conta própria poderia aprovar uma assinatura
 * que a aplicação não produz.
 *
 * Mora no app — e não só num script — porque as credenciais de storage existem
 * apenas na Vercel, como variáveis sensíveis que `vercel env pull` não devolve.
 * O cron `/api/cron/storage-check` roda isto onde elas existem.
 */

export type EtapaStorage = "gravacao" | "leitura" | "remocao";

export interface ResultadoStorage {
  /** false = faltam variáveis; "não deu para testar" nunca vira "passou". */
  testavel: boolean;
  ok: boolean;
  faltando: string[];
  caminho: string;
  etapas: { etapa: EtapaStorage; ok: boolean; detalhe: string }[];
}

interface Deps {
  env?: Record<string, string | undefined>;
  remoto?: () => boolean;
  put?: typeof putObject;
  req?: typeof s3Request;
}

const VARIAVEIS = [
  "STORAGE_S3_ENDPOINT",
  "STORAGE_S3_BUCKET",
  "STORAGE_S3_ACCESS_KEY_ID",
  "STORAGE_S3_SECRET_ACCESS_KEY",
] as const;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function verificarStorage(deps: Deps = {}): Promise<ResultadoStorage> {
  const env = deps.env ?? process.env;
  const put = deps.put ?? putObject;
  const req = deps.req ?? s3Request;
  const remoto = deps.remoto ?? isRemoteStorage;

  const faltando = VARIAVEIS.filter((k) => !env[k]);
  const marca = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}`;
  const caminho = `diagnostico/ida-e-volta-${marca}.txt`;
  const resultado: ResultadoStorage = {
    testavel: faltando.length === 0,
    ok: false,
    faltando: [...faltando],
    caminho,
    etapas: [],
  };
  if (!resultado.testavel) return resultado;

  // Variáveis presentes mas o módulo caiu no disco local: gravar "funcionaria"
  // e provaria nada sobre o bucket.
  if (!remoto()) {
    resultado.etapas.push({
      etapa: "gravacao",
      ok: false,
      detalhe: "lib/storage não está em modo remoto apesar das variáveis",
    });
    return resultado;
  }

  const conteudo = Buffer.from(
    `storage-check ${marca}\nObjeto de diagnóstico, apagado pela própria verificação.\n`,
    "utf8",
  );

  try {
    await put(caminho, conteudo, "text/plain");
    resultado.etapas.push({ etapa: "gravacao", ok: true, detalhe: "gravado" });
  } catch (e) {
    resultado.etapas.push({ etapa: "gravacao", ok: false, detalhe: msg(e) });
    return resultado;
  }

  try {
    const r = await req("GET", caminho);
    if (!r.ok) {
      resultado.etapas.push({ etapa: "leitura", ok: false, detalhe: `HTTP ${r.status}` });
    } else {
      const volta = Buffer.from(await r.arrayBuffer());
      const igual = volta.equals(conteudo);
      resultado.etapas.push({
        etapa: "leitura",
        ok: igual,
        detalhe: igual
          ? "byte a byte idêntico"
          : `voltou ${volta.length} bytes, gravei ${conteudo.length}`,
      });
    }
  } catch (e) {
    resultado.etapas.push({ etapa: "leitura", ok: false, detalhe: msg(e) });
  }

  // Apagar importa tanto quanto gravar: um bucket que aceita escrita e recusa
  // remoção acumularia lixo de diagnóstico a cada execução do cron.
  try {
    const r = await req("DELETE", caminho);
    const apagou = r.ok || r.status === 204;
    resultado.etapas.push({
      etapa: "remocao",
      ok: apagou,
      detalhe: apagou ? "apagado" : `HTTP ${r.status} — apague à mão: ${caminho}`,
    });
  } catch (e) {
    resultado.etapas.push({
      etapa: "remocao",
      ok: false,
      detalhe: `${msg(e)} — apague à mão: ${caminho}`,
    });
  }

  resultado.ok = resultado.etapas.length === 3 && resultado.etapas.every((x) => x.ok);
  return resultado;
}
