import { describe, it, expect } from "vitest";
import { createFocusDfe, erroTransitorio } from "@/lib/endurance/fiscal-providers/focus-dfe";

/**
 * Adaptador da distribuição de DF-e (D65). As formas de resposta seguem a
 * documentação do Focus NFe (doc.focusnfe.com.br, 10/12/2026).
 */
type Resp = { status?: number; body?: unknown; text?: string; headers?: Record<string, string> };
function fake(handler: (url: string, init: RequestInit) => Resp) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = handler(String(url), init);
    const status = r.status ?? 200;
    return new Response(r.text ?? JSON.stringify(r.body ?? {}), { status, headers: r.headers });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const dfe = (f: typeof fetch) => createFocusDfe({ token: "TOKEN", baseUrl: "https://api.focusnfe.com.br/", fetchImpl: f });
const CHAVE = "35261211222333000181550010000012341000012345";

describe("listar NF-e recebidas", () => {
  it("consulta por CNPJ e versão, autentica com o token, e lê X-Max-Version", async () => {
    const { f, calls } = fake(() => ({
      body: [
        {
          chave_nfe: CHAVE,
          nome_emitente: "Fornecedor X",
          documento_emitente: "11.222.333/0001-81",
          valor_total: "1012.00",
          data_emissao: "2026-12-09T10:00:00-03:00",
          situacao: "autorizada",
          manifestacao_destinatario: "nulo",
          nfe_completa: true,
          versao: 41,
        },
      ],
      headers: { "X-Max-Version": "41", "X-Total-Count": "1" },
    }));
    const r = await dfe(f).listarNfes("11.222.333/0001-81", 40);
    expect(calls[0].url).toBe("https://api.focusnfe.com.br/v2/nfes_recebidas?cnpj=11222333000181&versao=40");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(
      "Basic " + Buffer.from("TOKEN:").toString("base64"),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.maxVersao).toBe(41);
    expect(r.itens[0]).toMatchObject({
      chave: CHAVE,
      emitenteDoc: "11222333000181",
      valorTotal: 1012,
      situacao: "autorizada",
      manifestacao: "",
      completa: true,
      versao: 41,
    });
  });
  it("primeira consulta não manda versao", async () => {
    const { f, calls } = fake(() => ({ body: [] }));
    await dfe(f).listarNfes("11222333000181", 0);
    expect(calls[0].url).not.toContain("versao");
  });
  it("sem X-Max-Version, a maior versão da lista vale (e nunca volta atrás)", async () => {
    const { f } = fake(() => ({ body: [{ chave_nfe: CHAVE, versao: 7 }] }));
    const r = await dfe(f).listarNfes("11222333000181", 9);
    expect(r.ok && r.maxVersao).toBe(9);
  });
  it("cancelada é reconhecida", async () => {
    const { f } = fake(() => ({ body: [{ chave_nfe: CHAVE, situacao: "cancelada", data_cancelamento: "2026-12-09T12:00:00-03:00" }] }));
    const r = await dfe(f).listarNfes("11222333000181", 0);
    expect(r.ok && r.itens[0].situacao).toBe("cancelada");
  });
});

describe("erros: recusa × indisponibilidade", () => {
  it("403 'CNPJ não autorizado' não é transitório", async () => {
    const { f } = fake(() => ({ status: 403, body: { codigo: "permissao_negada", mensagem: "CNPJ do emitente não autorizado." } }));
    const r = await dfe(f).listarNfes("11222333000181", 0);
    expect(r).toMatchObject({ ok: false, transitorio: false, mensagem: "CNPJ do emitente não autorizado." });
  });
  it("429 e 5xx são transitórios; queda de rede também", async () => {
    expect(erroTransitorio(429)).toBe(true);
    expect(erroTransitorio(503)).toBe(true);
    expect(erroTransitorio(400)).toBe(false);
    const f = (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    const r = await dfe(f).listarCtes("11222333000181", 0);
    expect(r).toMatchObject({ ok: false, transitorio: true });
  });
});

describe("XML e CT-e", () => {
  it("baixa o XML completo pela chave", async () => {
    const { f, calls } = fake(() => ({ text: "<nfeProc><NFe/></nfeProc>" }));
    const r = await dfe(f).baixarXml("nfe", CHAVE);
    expect(calls[0].url).toBe(`https://api.focusnfe.com.br/v2/nfes_recebidas/${CHAVE}.xml`);
    expect(r.ok && r.xml).toContain("nfeProc");
  });
  it("resposta que não é XML fiscal é recusada", async () => {
    const { f } = fake(() => ({ text: "<html>erro</html>" }));
    expect((await dfe(f).baixarXml("cte", CHAVE)).ok).toBe(false);
  });
  it("lista CT-e pela chave_cte", async () => {
    const { f, calls } = fake(() => ({ body: [{ chave_cte: CHAVE.replace("55", "57"), situacao: "autorizado", valor_total: "13.14", versao: 3 }] }));
    const r = await dfe(f).listarCtes("11222333000181", 0);
    expect(calls[0].url).toContain("/v2/ctes_recebidas?cnpj=");
    expect(r.ok && r.itens[0]).toMatchObject({ situacao: "autorizada", valorTotal: 13.14, versao: 3 });
  });
});

describe("manifestação do destinatário", () => {
  it("manda o tipo; justificativa só em 'não realizada'", async () => {
    const { f, calls } = fake(() => ({ body: { status: "evento_registrado", status_sefaz: "135", protocolo: "1352600" } }));
    const d = dfe(f);
    await d.manifestar(CHAVE, "ciencia", "ignorada");
    await d.manifestar(CHAVE, "nao_realizada", "Mercadoria nunca foi pedida pela empresa");
    expect(calls[0].url).toBe(`https://api.focusnfe.com.br/v2/nfes_recebidas/${CHAVE}/manifesto`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ tipo: "ciencia" });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      tipo: "nao_realizada",
      justificativa: "Mercadoria nunca foi pedida pela empresa",
    });
  });
  it("evento duplicado (573) é o estado desejado: sucesso", async () => {
    const { f } = fake(() => ({ body: { status: "erro", status_sefaz: "573", mensagem_sefaz: "Duplicidade de evento" } }));
    expect((await dfe(f).manifestar(CHAVE, "confirmacao")).ok).toBe(true);
  });
  it("recusa da SEFAZ chega ao usuário", async () => {
    const { f } = fake(() => ({ body: { status: "erro", status_sefaz: "596", mensagem_sefaz: "Prazo encerrado" } }));
    expect(await dfe(f).manifestar(CHAVE, "confirmacao")).toMatchObject({ ok: false, mensagem: "Prazo encerrado" });
  });
});
