import { describe, it, expect, vi } from "vitest";
import {
  fetchXmlContent,
  separarPorRecuperabilidade,
  xmlConfereComDocumento,
  type DocumentoSemCopia,
} from "@/lib/endurance/fiscal-xml";

/**
 * Retenção legal do XML da NFC-e.
 *
 * A obrigação é de 5 anos. A captura na emissão é best-effort — e tem de ser:
 * quando o download roda, a nota JÁ está autorizada na SEFAZ, e recusar a venda
 * porque o arquivo não baixou não desfaz o documento, só prejudica o cliente
 * duas vezes.
 *
 * O defeito não estava no best-effort; estava no que vinha depois dele: NADA. O
 * endereço do XML no provedor era usado uma vez e descartado junto com a
 * resposta. Documento que falhasse o download ficava sem cópia **e sem como
 * buscá-la** — a única pista era uma linha de log. Em cinco anos, nada.
 *
 * O que estes testes guardam é a propriedade que fecha isso: dá para dizer
 * quais documentos são recuperáveis, e o que se baixa de volta é conferido
 * antes de virar cópia legal.
 */

describe("o que se baixa tem de ser o documento certo", () => {
  const CHAVE = "35260712345678901234650010000000011000000017";

  it("aceita XML que contém a chave de acesso do documento", () => {
    const xml = `<?xml version="1.0"?><nfeProc><protNFe><infProt><chNFe>${CHAVE}</chNFe></infProt></protNFe></nfeProc>`;
    expect(xmlConfereComDocumento(xml, CHAVE)).toBe(true);
  });

  it("recusa página de erro do provedor que começa com '<'", () => {
    // Esta é a razão de a conferência existir. `fetchXmlContent` só checa se o
    // texto começa com '<' ou '<?xml' — uma página de erro em HTML passa. Sem
    // esta segunda tranca, ela seria gravada como cópia legal: um arquivo que
    // parece guardado e não serve em fiscalização nenhuma.
    const html = "<html><body><h1>403 Forbidden</h1></body></html>";
    expect(xmlConfereComDocumento(html, CHAVE)).toBe(false);
  });

  it("recusa XML de OUTRO documento", () => {
    const outra = "35260799999999999999650010000000019000000013";
    const xml = `<?xml version="1.0"?><nfeProc><chNFe>${outra}</chNFe></nfeProc>`;
    expect(xmlConfereComDocumento(xml, CHAVE)).toBe(false);
  });

  it("vazio de qualquer lado não confere", () => {
    expect(xmlConfereComDocumento("", CHAVE)).toBe(false);
    expect(xmlConfereComDocumento("<x/>", "")).toBe(false);
  });
});

describe("separar o que dá para recuperar do que não dá", () => {
  const base: DocumentoSemCopia = {
    id: "d1",
    organizationId: "org1",
    chave: "351",
    numero: 1,
    dataEmissao: new Date("2026-12-01"),
    provider: "focusnfe",
    xmlUrlProvider: "https://provedor/xml/1",
  };

  it("com endereço é recuperável; sem endereço, não", () => {
    const { recuperaveis, semEndereco } = separarPorRecuperabilidade([
      base,
      { ...base, id: "d2", numero: 2, xmlUrlProvider: "" },
    ]);
    expect(recuperaveis.map((d) => d.id)).toEqual(["d1"]);
    expect(semEndereco.map((d) => d.id)).toEqual(["d2"]);
  });

  it("documento antigo, emitido antes da coluna existir, cai em sem-endereço", () => {
    // É o comportamento correto, não uma lacuna: para esses o endereço
    // realmente não existe mais. Dizer isso é melhor que inventar um e falhar
    // silenciosamente na hora da fiscalização.
    const { recuperaveis, semEndereco } = separarPorRecuperabilidade([
      { ...base, provider: "", xmlUrlProvider: "" },
    ]);
    expect(recuperaveis).toHaveLength(0);
    expect(semEndereco).toHaveLength(1);
  });

  it("lista vazia não quebra", () => {
    const r = separarPorRecuperabilidade([]);
    expect(r.recuperaveis).toEqual([]);
    expect(r.semEndereco).toEqual([]);
  });
});

describe("download best-effort", () => {
  const resp = (body: string, status = 200) =>
    vi.fn().mockResolvedValue(new Response(body, { status }));

  it("devolve o conteúdo quando parece XML", async () => {
    const xml = '<?xml version="1.0"?><nfeProc/>';
    const r = await fetchXmlContent("https://p/x", { fetchImpl: resp(xml) });
    expect(r).toBe(xml);
  });

  it("HTTP de erro devolve vazio, não a mensagem de erro", async () => {
    const r = await fetchXmlContent("https://p/x", {
      fetchImpl: resp("AccessDenied", 403),
    });
    expect(r).toBe("");
  });

  it("corpo que não parece marcação devolve vazio", async () => {
    const r = await fetchXmlContent("https://p/x", {
      fetchImpl: resp('{"erro":"nao encontrado"}'),
    });
    expect(r).toBe("");
  });

  it("rede caindo não propaga exceção — a nota já está autorizada", async () => {
    const r = await fetchXmlContent("https://p/x", {
      fetchImpl: vi.fn().mockRejectedValue(new Error("ECONNRESET")),
    });
    expect(r).toBe("");
  });

  it("sem URL não tenta nada", async () => {
    const f = vi.fn();
    expect(await fetchXmlContent("", { fetchImpl: f })).toBe("");
    expect(await fetchXmlContent(null, { fetchImpl: f })).toBe("");
    expect(await fetchXmlContent(undefined, { fetchImpl: f })).toBe("");
    expect(f).not.toHaveBeenCalled();
  });

  it("as duas trancas juntas: baixou, parece XML, mas não é o documento", async () => {
    // O caso que motivou a segunda conferência. `fetchXmlContent` aprova — o
    // texto começa com '<'. Só a chave de acesso revela que é outra coisa.
    const html = "<html><body>Sessão expirada</body></html>";
    const baixado = await fetchXmlContent("https://p/x", {
      fetchImpl: resp(html),
    });
    expect(baixado).toBe(html);
    expect(xmlConfereComDocumento(baixado, "351")).toBe(false);
  });
});
