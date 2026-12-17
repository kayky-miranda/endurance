import { describe, expect, it } from "vitest";
import { deflateSync, inflateSync } from "node:zlib";
import {
  ACOES,
  acoesPossiveis,
  calcularOrcamento,
  parcelasDaCondicao,
  situacaoOrcamento,
  type QuoteStatus,
} from "@/lib/endurance/quote-rules";
import { MiniPdf, larguraTexto, lerImagem, quebrar } from "@/lib/pdf/mini-pdf";

describe("contas do orçamento (centavos)", () => {
  it("desconto do item, depois o geral em %", () => {
    const t = calcularOrcamento(
      [
        { quantity: 3, unitPrice: 189.9, discount: 9.7 },
        { quantity: 7, unitPrice: 17.33 },
      ],
      { tipo: "percentual", valor: 10 },
    );
    expect(t).toEqual({ subtotalC: 69101, itemsDiscountC: 970, discountC: 6813, totalC: 61318, linhasC: [56000, 12131] });
  });
  it("0,1 + 0,2 não vira 0,30000000000000004", () => {
    expect(calcularOrcamento([{ quantity: 1, unitPrice: 0.1 }, { quantity: 1, unitPrice: 0.2 }]).totalC).toBe(30);
  });
  it("desconto nunca passa da base nem deixa total negativo", () => {
    expect(calcularOrcamento([{ quantity: 1, unitPrice: 10, discount: 50 }]).totalC).toBe(0);
    expect(calcularOrcamento([{ quantity: 1, unitPrice: 10 }], { tipo: "valor", valor: 99 }).totalC).toBe(0);
    expect(calcularOrcamento([{ quantity: 1, unitPrice: 10 }], { tipo: "percentual", valor: 500 }).totalC).toBe(0);
  });
  it("entrada inválida não vira NaN", () => {
    const t = calcularOrcamento([{ quantity: NaN, unitPrice: -5, discount: NaN }], { tipo: "valor", valor: NaN });
    expect(t.totalC).toBe(0);
  });
});

describe("situação", () => {
  const agora = new Date("2026-12-17T15:00:00Z");
  it("vale até o fim do dia da validade, em Brasília", () => {
    const val = new Date("2026-12-17T15:00:00Z");
    expect(situacaoOrcamento("enviado", val, new Date("2026-12-18T02:59:00Z"))).toBe("enviado");
    expect(situacaoOrcamento("enviado", val, new Date("2026-12-18T03:01:00Z"))).toBe("expirado");
  });
  it("só expira o que está com o cliente", () => {
    const ontem = new Date("2026-12-16T15:00:00Z");
    for (const s of ["rascunho", "aprovado", "recusado", "convertido", "cancelado"])
      expect(situacaoOrcamento(s, ontem, agora)).toBe(s);
  });
  it("finais não têm ação; expirado não pode ser aprovado", () => {
    expect(acoesPossiveis("convertido")).toEqual([]);
    expect(acoesPossiveis("cancelado")).toEqual([]);
    expect(acoesPossiveis("expirado" as QuoteStatus)).not.toContain("aprovar");
    expect(ACOES.enviar.de).toEqual(["rascunho"]);
  });
});

describe("parcelas", () => {
  const base = new Date("2026-12-17T15:00:00Z");
  it("divide e joga a sobra na última", () => {
    expect(parcelasDaCondicao("30/60/90 dias", 10000, base)).toEqual([
      { venc: "2027-01-16", valor: 33.33 },
      { venc: "2027-02-15", valor: 33.33 },
      { venc: "2027-03-17", valor: 33.34 },
    ]);
  });
  it("à vista vence hoje; texto livre vira uma parcela em 30 dias", () => {
    expect(parcelasDaCondicao("à vista", 500, base)).toEqual([{ venc: "2026-12-17", valor: 5 }]);
    expect(parcelasDaCondicao("a combinar", 500, base)).toEqual([{ venc: "2027-01-16", valor: 5 }]);
  });
});

describe("mini-pdf", () => {
  const conteudo = (b: Buffer) => {
    const s = b.toString("latin1");
    return [...s.matchAll(/\/FlateDecode \/Length (\d+) >>\nstream\n/g)]
      .map((m) => inflateSync(b.subarray(m.index + m[0].length, m.index + m[0].length + Number(m[1]))).toString("latin1"))
      .join("\n");
  };
  it("estrutura: xref aponta para os objetos", () => {
    const d = new MiniPdf("Orçamento");
    d.texto("Olá, ação! R$ 1,00", 10, 10);
    d.novaPagina();
    const b = d.gerar();
    const s = b.toString("latin1");
    expect(s.startsWith("%PDF-1.4")).toBe(true);
    const ini = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(ini, ini + 4)).toBe("xref");
    const offs = [...s.slice(ini).matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
    offs.forEach((o, i) => expect(s.slice(o).startsWith(`${i + 1} 0 obj`)).toBe(true));
    expect(s).toContain("/Count 2");
  });
  it("acentos em WinAnsi e texto não injeta comando no PDF", () => {
    const d = new MiniPdf("x");
    d.texto(") Tj ET (ção", 0, 0);
    const c = conteudo(d.gerar());
    expect(c).toContain(`<${Buffer.from(") Tj ET (ção", "latin1").toString("hex")}>`);
    expect(c).not.toContain(") Tj ET (");
  });
  it("mede e quebra linhas", () => {
    expect(larguraTexto("AV", 1000)).toBe(1334);
    expect(larguraTexto("ã", 1000)).toBe(larguraTexto("a", 1000));
    const l = quebrar("palavras bem comuns numa frase " + "x".repeat(80), 100, 10);
    expect(l.length).toBeGreaterThan(3);
    for (const s of l) expect(larguraTexto(s, 10)).toBeLessThanOrEqual(100);
  });
  it("PNG com transparência vira RGB sobre branco; lixo é ignorado", () => {
    const chunk = (t: string, d: Buffer) => {
      const n = Buffer.alloc(4);
      n.writeUInt32BE(d.length);
      return Buffer.concat([n, Buffer.from(t, "latin1"), d, Buffer.alloc(4)]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const px = Buffer.from([0, 255, 0, 0, 255, 0, 0, 0, 0]);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(px)),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    const im = lerImagem(`data:image/png;base64,${png.toString("base64")}`)!;
    expect([...inflateSync(im.dados)]).toEqual([255, 0, 0, 255, 255, 255]);
    expect(lerImagem("data:image/svg+xml;base64,PHN2Zy8+")).toBeNull();
    expect(lerImagem("data:image/png;base64,AAAA")).toBeNull();
    expect(lerImagem(null)).toBeNull();
  });
});
