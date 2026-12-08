import { describe, it, expect, vi } from "vitest";
import { verificarStorage } from "@/lib/storage-check";

/**
 * A verificação do bucket (B5). O que ela não pode fazer: dizer "passou"
 * quando não testou, e deixar lixo no bucket quando a leitura falha.
 */

const ENV = {
  STORAGE_S3_ENDPOINT: "https://r2.exemplo",
  STORAGE_S3_BUCKET: "b",
  STORAGE_S3_ACCESS_KEY_ID: "k",
  STORAGE_S3_SECRET_ACCESS_KEY: "s",
};

/** Bucket em memória que se comporta como o de verdade. */
function bucket() {
  const objetos = new Map<string, Buffer>();
  const put = vi.fn(async (key: string, body: Buffer) => {
    objetos.set(key, body);
    return { key, url: `https://pub/${key}` };
  });
  const req = vi.fn(async (method: string, key: string) => {
    if (method === "GET") {
      const b = objetos.get(key);
      return b
        ? new Response(new Uint8Array(b), { status: 200 })
        : new Response(null, { status: 404 });
    }
    if (method === "DELETE") {
      objetos.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 400 });
  });
  return { objetos, put, req };
}

describe("verificarStorage", () => {
  it("sem as variáveis: NÃO testável, e nunca ok", async () => {
    const b = bucket();
    const r = await verificarStorage({ env: {}, remoto: () => true, put: b.put as never, req: b.req as never });
    expect(r.testavel).toBe(false);
    expect(r.ok).toBe(false);
    expect(r.faltando).toContain("STORAGE_S3_BUCKET");
    expect(b.put).not.toHaveBeenCalled();
  });

  it("ida e volta completa: grava, lê igual, apaga — e não deixa objeto", async () => {
    const b = bucket();
    const r = await verificarStorage({ env: ENV, remoto: () => true, put: b.put as never, req: b.req as never });
    expect(r.ok).toBe(true);
    expect(r.etapas.map((e) => e.etapa)).toEqual(["gravacao", "leitura", "remocao"]);
    expect(r.caminho.startsWith("diagnostico/")).toBe(true);
    expect(b.objetos.size).toBe(0);
  });

  it("leitura divergente reprova, mas ainda apaga o objeto", async () => {
    const b = bucket();
    b.req.mockImplementation(async (method: string, key: string) => {
      if (method === "GET") return new Response("outra coisa", { status: 200 });
      b.objetos.delete(key);
      return new Response(null, { status: 204 });
    });
    const r = await verificarStorage({ env: ENV, remoto: () => true, put: b.put as never, req: b.req as never });
    expect(r.ok).toBe(false);
    expect(r.etapas.find((e) => e.etapa === "leitura")?.ok).toBe(false);
    expect(r.etapas.find((e) => e.etapa === "remocao")?.ok).toBe(true);
    expect(b.objetos.size).toBe(0);
  });

  it("gravação recusada (chave revogada) reprova e não tenta ler", async () => {
    const b = bucket();
    b.put.mockRejectedValueOnce(new Error("storage_put_403"));
    const r = await verificarStorage({ env: ENV, remoto: () => true, put: b.put as never, req: b.req as never });
    expect(r.ok).toBe(false);
    expect(r.etapas).toEqual([{ etapa: "gravacao", ok: false, detalhe: "storage_put_403" }]);
    expect(b.req).not.toHaveBeenCalled();
  });

  it("variáveis presentes mas storage em disco local: reprova sem gravar", async () => {
    const b = bucket();
    const r = await verificarStorage({ env: ENV, remoto: () => false, put: b.put as never, req: b.req as never });
    expect(r.ok).toBe(false);
    expect(b.put).not.toHaveBeenCalled();
  });

  it("remoção recusada reprova e diz qual objeto apagar à mão", async () => {
    const b = bucket();
    b.req.mockImplementation(async (method: string, key: string) =>
      method === "GET"
        ? new Response(new Uint8Array(b.objetos.get(key)!), { status: 200 })
        : new Response(null, { status: 403 }),
    );
    const r = await verificarStorage({ env: ENV, remoto: () => true, put: b.put as never, req: b.req as never });
    expect(r.ok).toBe(false);
    const rem = r.etapas.find((e) => e.etapa === "remocao")!;
    expect(rem.ok).toBe(false);
    expect(rem.detalhe).toContain(r.caminho);
  });
});
