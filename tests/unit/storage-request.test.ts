import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * `s3Request` — a requisição assinada que PUT, GET e DELETE compartilham.
 *
 * Ela nasceu de dentro de `putS3`, onde a assinatura SigV4 estava embutida na
 * gravação. A extração foi necessária porque o projeto passou a precisar de ler
 * e apagar (diagnóstico de ida e volta, e migração de XML), e reimplementar
 * SigV4 em cada chamador é pedir para uma cópia divergir. Assinatura divergente
 * falha com `SignatureDoesNotMatch`, que não diz qual das duas está errada.
 *
 * O que estes testes guardam é exatamente o que a extração pôde quebrar:
 *
 *  - o método tem de entrar no canonical request; se não entrar, a assinatura
 *    de um GET valeria para um DELETE, e um bucket correto recusaria os dois;
 *  - GET e DELETE não podem levar corpo — `fetch` recusa `body` nesses métodos,
 *    e um `Uint8Array` vazio ainda é um corpo;
 *  - o hash do payload vazio tem de ser o do vazio, não o do último PUT;
 *  - sem configuração, a função falha em vez de montar uma URL `undefined`.
 */

const VARS = [
  "STORAGE_S3_ENDPOINT",
  "STORAGE_S3_BUCKET",
  "STORAGE_S3_REGION",
  "STORAGE_S3_ACCESS_KEY_ID",
  "STORAGE_S3_SECRET_ACCESS_KEY",
  "STORAGE_PUBLIC_BASE_URL",
] as const;

const original: Record<string, string | undefined> = {};
let fetchMock: ReturnType<typeof vi.fn>;

/** SHA-256 do corpo vazio — constante conhecida do protocolo SigV4. */
const HASH_VAZIO =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function configurar() {
  process.env.STORAGE_S3_ENDPOINT = "https://conta.r2.cloudflarestorage.com";
  process.env.STORAGE_S3_BUCKET = "endurance";
  process.env.STORAGE_S3_REGION = "auto";
  process.env.STORAGE_S3_ACCESS_KEY_ID = "AKIAEXEMPLO";
  process.env.STORAGE_S3_SECRET_ACCESS_KEY = "segredo";
}

beforeEach(() => {
  vi.resetModules();
  for (const v of VARS) {
    original[v] = process.env[v];
    delete process.env[v];
  }
  fetchMock = vi.fn().mockResolvedValue(new Response("", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  for (const v of VARS) {
    if (original[v] === undefined) delete process.env[v];
    else process.env[v] = original[v];
  }
  vi.unstubAllGlobals();
});

async function carregar() {
  return (await import("@/lib/storage")) as typeof import("@/lib/storage");
}

function chamada() {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
  const h = init.headers as Record<string, string>;
  return { url: url.toString(), init, headers: h };
}

describe("montagem da requisição", () => {
  it("compõe a URL a partir de endpoint, bucket e chave", async () => {
    configurar();
    const { s3Request } = await carregar();
    await s3Request("GET", "fiscal/org-1/nota.xml");
    expect(chamada().url).toBe(
      "https://conta.r2.cloudflarestorage.com/endurance/fiscal/org-1/nota.xml",
    );
  });

  it("assina com o método recebido, não com PUT fixo", async () => {
    configurar();
    const { s3Request } = await carregar();

    await s3Request("GET", "a.txt");
    const get = chamada().headers.Authorization;
    fetchMock.mockClear();

    await s3Request("DELETE", "a.txt");
    const del = chamada().headers.Authorization;

    // Mesma chave, mesmo instante aproximado, métodos diferentes: se o método
    // não entrasse no canonical request, as duas assinaturas sairiam iguais.
    expect(get).not.toBe(del);
  });

  it("GET e DELETE vão sem corpo — fetch recusa body nesses métodos", async () => {
    configurar();
    const { s3Request } = await carregar();
    for (const m of ["GET", "DELETE"] as const) {
      fetchMock.mockClear();
      await s3Request(m, "a.txt");
      expect(chamada().init.body).toBeUndefined();
    }
  });

  it("PUT leva o corpo e o Content-Type", async () => {
    configurar();
    const { s3Request } = await carregar();
    await s3Request("PUT", "a.png", Buffer.from("imagem"), "image/png");
    const { init, headers } = chamada();
    expect(headers["Content-Type"]).toBe("image/png");
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(init.body as Uint8Array).toString()).toBe("imagem");
  });

  it("sem corpo, o hash do payload é o do vazio", async () => {
    // Se este valor vazasse de uma chamada anterior, todo GET depois de um PUT
    // falharia com SignatureDoesNotMatch — e só em produção, onde há PUT.
    configurar();
    const { s3Request } = await carregar();
    await s3Request("GET", "a.txt");
    expect(chamada().headers["x-amz-content-sha256"]).toBe(HASH_VAZIO);
  });

  it("manda os três cabeçalhos que assinou", async () => {
    configurar();
    const { s3Request } = await carregar();
    await s3Request("GET", "a.txt");
    const { headers } = chamada();
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=/);
    expect(headers.Authorization).toContain(
      "SignedHeaders=host;x-amz-content-sha256;x-amz-date",
    );
    expect(headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
    expect(headers["x-amz-content-sha256"]).toBeDefined();
  });
});

describe("guardas", () => {
  it("sem configuração, falha em vez de montar URL com undefined", async () => {
    const { s3Request } = await carregar();
    await expect(s3Request("GET", "a.txt")).rejects.toThrow(
      "storage_s3_nao_configurado",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("configuração pela metade também falha", async () => {
    process.env.STORAGE_S3_ENDPOINT = "https://conta.r2.cloudflarestorage.com";
    process.env.STORAGE_S3_BUCKET = "endurance";
    const { s3Request } = await carregar();
    await expect(s3Request("GET", "a.txt")).rejects.toThrow(
      "storage_s3_nao_configurado",
    );
  });
});

describe("putObject sobre s3Request", () => {
  it("devolve a URL do domínio público quando há um", async () => {
    configurar();
    process.env.STORAGE_PUBLIC_BASE_URL = "https://arquivos.endurance-erp.com.br/";
    const { putObject } = await carregar();
    const r = await putObject("campaigns/c1/slide_1.png", Buffer.from("x"), "image/png");
    expect(r.url).toBe(
      "https://arquivos.endurance-erp.com.br/campaigns/c1/slide_1.png",
    );
  });

  it("sem domínio público, devolve a URL do próprio bucket", async () => {
    // Antes da extração esta linha usava `url.toString()` de uma variável local
    // do `putS3`; ao mover o corpo, era o ponto mais fácil de quebrar sem que
    // nada reclamasse — a gravação continuaria funcionando e a URL devolvida
    // viraria lixo.
    configurar();
    const { putObject } = await carregar();
    const r = await putObject("fiscal/org-1/nota.xml", Buffer.from("<xml/>"), "text/xml");
    expect(r.url).toBe(
      "https://conta.r2.cloudflarestorage.com/endurance/fiscal/org-1/nota.xml",
    );
  });

  it("erro do bucket vira exceção com o status", async () => {
    configurar();
    fetchMock.mockResolvedValue(new Response("AccessDenied", { status: 403 }));
    const { putObject } = await carregar();
    await expect(
      putObject("a.txt", Buffer.from("x"), "text/plain"),
    ).rejects.toThrow("storage_s3_403");
  });
});
