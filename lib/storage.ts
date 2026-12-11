import "server-only";
import { createHash, createHmac } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { logger } from "@/lib/logger";

/**
 * Storage de objetos (imagens, XML fiscal, logos, carrosséis).
 *
 * Com as envs STORAGE_S3_* definidas, sobe para um bucket S3-compatível
 * (AWS S3 ou Cloudflare R2) via assinatura SigV4 nativa — sem SDK pesado.
 * Sem as envs, grava em public/ (dev/local). Em serverless o filesystem é
 * EFÊMERO, então o S3/R2 é obrigatório em produção para os assets não sumirem.
 */

const S3_ENDPOINT = process.env.STORAGE_S3_ENDPOINT; // R2: https://<acct>.r2.cloudflarestorage.com
const S3_REGION = process.env.STORAGE_S3_REGION || "auto";
const S3_BUCKET = process.env.STORAGE_S3_BUCKET;
const S3_KEY = process.env.STORAGE_S3_ACCESS_KEY_ID;
const S3_SECRET = process.env.STORAGE_S3_SECRET_ACCESS_KEY;
const S3_PUBLIC_BASE = process.env.STORAGE_PUBLIC_BASE_URL; // ex.: https://cdn.endurance.app

const USE_S3 = Boolean(S3_ENDPOINT && S3_BUCKET && S3_KEY && S3_SECRET);

export interface PutResult {
  key: string;
  url: string;
}

/** true quando o storage remoto (S3/R2) está configurado. */
export function isRemoteStorage(): boolean {
  return USE_S3;
}

const sha256hex = (s: Buffer | string) =>
  createHash("sha256").update(s).digest("hex");
const hmac = (key: Buffer | string, s: string) =>
  createHmac("sha256", key).update(s).digest();

/**
 * Núcleo do SigV4: deriva a signing key (HMAC encadeado) e assina a
 * string-to-sign. Exposto para teste contra o vetor oficial da AWS.
 */
export function sigV4Signature(opts: {
  secretKey: string;
  dateStamp: string; // YYYYMMDD
  region: string;
  service: string;
  stringToSign: string;
}): string {
  const kDate = hmac(`AWS4${opts.secretKey}`, opts.dateStamp);
  const kRegion = hmac(kDate, opts.region);
  const kService = hmac(kRegion, opts.service);
  const kSigning = hmac(kService, "aws4_request");
  return createHmac("sha256", kSigning).update(opts.stringToSign).digest("hex");
}

/**
 * Uma requisição assinada ao bucket — a parte que PUT, GET e DELETE têm igual.
 *
 * Nasceu de dentro de `putS3`, onde a assinatura SigV4 estava embutida junto
 * com a gravação. Separar foi necessário porque o projeto passou a precisar de
 * LER e APAGAR, e não só gravar: o diagnóstico de ida e volta
 * (`scripts/check-storage.mts`) precisa dos três para provar que o bucket
 * funciona de verdade, e a migração de XML precisa conferir o que subiu antes
 * de considerar o arquivo migrado.
 *
 * Reimplementar SigV4 em cada chamador seria pedir para uma das cópias
 * divergir — e assinatura que divirja falha com `SignatureDoesNotMatch`, que
 * não diz qual das duas está errada.
 */
export async function s3Request(
  method: "PUT" | "GET" | "DELETE" | "HEAD",
  key: string,
  body?: Buffer,
  contentType?: string,
): Promise<Response> {
  if (!S3_ENDPOINT || !S3_BUCKET || !S3_KEY || !S3_SECRET)
    throw new Error("storage_s3_nao_configurado");

  const corpo = body ?? Buffer.alloc(0);
  const url = new URL(`${S3_ENDPOINT}/${S3_BUCKET}/${key}`);
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, ""); // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8);
  const service = "s3";
  const payloadHash = sha256hex(corpo);

  const canonicalUri = url.pathname
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const canonicalHeaders =
    `host:${url.host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    method,
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/${S3_REGION}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256hex(canonicalRequest),
  ].join("\n");
  const signature = sigV4Signature({
    secretKey: S3_SECRET,
    dateStamp,
    region: S3_REGION,
    service,
    stringToSign,
  });
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${S3_KEY}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    Authorization: authorization,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
  };
  if (contentType) headers["Content-Type"] = contentType;

  return fetch(url, {
    method,
    headers,
    // Buffer é um Uint8Array (BodyInit válido); o cast evita o atrito de tipos
    // entre @types/node e a lib DOM do fetch. GET e DELETE vão sem corpo:
    // mandar um Uint8Array vazio faz o fetch recusar nesses métodos.
    body: method === "PUT" ? new Uint8Array(corpo) : undefined,
  });
}

/** URL pública do objeto, se houver domínio público configurado. */
function urlPublica(key: string): string {
  return S3_PUBLIC_BASE
    ? `${S3_PUBLIC_BASE.replace(/\/$/, "")}/${key}`
    : `${S3_ENDPOINT}/${S3_BUCKET}/${key}`;
}

async function putS3(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<PutResult> {
  const res = await s3Request("PUT", key, body, contentType);
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    logger.error("Storage S3 PUT falhou", {
      status: res.status,
      key,
      detail: detail.slice(0, 200),
    });
    throw new Error(`storage_s3_${res.status}`);
  }

  return { key, url: urlPublica(key) };
}

async function putLocal(key: string, body: Buffer): Promise<PutResult> {
  const dest = path.join(process.cwd(), "public", key);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, body);
  return { key, url: `/${key}` };
}

/**
 * Grava um objeto e devolve a URL pública. `key` é o caminho lógico
 * (ex.: "campaigns/<id>/slide_1.png", "fiscal/<org>/<doc>.xml").
 */
export async function putObject(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<PutResult> {
  return USE_S3 ? putS3(key, body, contentType) : putLocal(key, body);
}

// ---------------------------------------------------------------------------
// Armazenamento PRIVADO (anexos de compras, D65).
//
// `putObject` grava para ser servido publicamente (logo, carrossel; local:
// em public/). Anexo — foto de mercadoria avariada, cotação em PDF — não pode
// ter URL pública: é lido só por uma rota que confere a empresa. No S3/R2 o
// objeto fica no bucket (privado) e é lido com assinatura; local, fora de
// public/ (`.data/privado`, ignorado pelo git).
// ---------------------------------------------------------------------------

const PRIVADO_LOCAL = path.join(process.cwd(), ".data", "privado");

function caminhoLocalSeguro(key: string): string {
  const dest = path.resolve(PRIVADO_LOCAL, key);
  // Nada de "../" escapando da pasta privada.
  if (!dest.startsWith(path.resolve(PRIVADO_LOCAL) + path.sep))
    throw new Error("chave_invalida");
  return dest;
}

export async function putPrivado(key: string, body: Buffer, contentType: string): Promise<void> {
  if (USE_S3) {
    const res = await s3Request("PUT", key, body, contentType);
    if (!res.ok) throw new Error(`storage_s3_${res.status}`);
    return;
  }
  const dest = caminhoLocalSeguro(key);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, body);
}

export async function getPrivado(key: string): Promise<Buffer | null> {
  if (USE_S3) {
    const res = await s3Request("GET", key);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`storage_s3_${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  try {
    const { readFile } = await import("node:fs/promises");
    return await readFile(caminhoLocalSeguro(key));
  } catch {
    return null;
  }
}

export async function deletePrivado(key: string): Promise<void> {
  if (USE_S3) {
    await s3Request("DELETE", key).catch(() => undefined);
    return;
  }
  const { rm } = await import("node:fs/promises");
  await rm(caminhoLocalSeguro(key), { force: true }).catch(() => undefined);
}
