import { describe, it, expect } from "vitest";
import {
  aplicarBps,
  calcularAssinatura,
  calcularExcedente,
  centsParaBRLSimples,
  custoFornecedorFiscal,
  montarFatura,
  reaisParaCents,
  type CondicoesComerciais,
} from "@/lib/endurance/billing-engine";

/**
 * Os oito casos financeiros de referência do direcionamento comercial,
 * escritos como o documento os descreve.
 *
 * São o contrato do motor: se um deles mudar de resultado, mudou o preço que
 * o cliente paga — e isso não pode acontecer por acidente de refatoração.
 */

const FLEX: CondicoesComerciais = {
  estrategia: "HYBRID",
  mensalidadeCents: 14_990, // R$ 149,90
  percentualBps: 50, // 0,5%
  tetoCents: 59_990, // R$ 599,90
};
const GROWTH: CondicoesComerciais = {
  estrategia: "FIXED",
  mensalidadeCents: 39_990, // R$ 399,90
  percentualBps: 0,
  tetoCents: 0,
};
const SCALE: CondicoesComerciais = {
  estrategia: "FIXED",
  mensalidadeCents: 69_990, // R$ 699,90
  percentualBps: 0,
  tetoCents: 0,
};

const DOC_EXCEDENTE = 25; // R$ 0,25
const docs = (incluido: number, consumido: number) => ({
  recurso: "Documentos fiscais",
  incluido,
  consumido,
  precoUnitarioCents: DOC_EXCEDENTE,
});

describe("casos financeiros de referência", () => {
  it("1 · Flex sem vendas e sem excedentes → R$ 149,90", () => {
    const f = montarFatura({ condicoes: FLEX, vendasElegiveisCents: 0 });
    expect(f.totalCents).toBe(14_990);
    expect(centsParaBRLSimples(f.totalCents)).toBe("R$ 149,90");
  });

  it("2 · Flex com R$ 20.000 em vendas → R$ 249,90", () => {
    const f = montarFatura({
      condicoes: FLEX,
      vendasElegiveisCents: reaisParaCents("20000.00"),
    });
    expect(f.assinatura.variavelCents).toBe(10_000); // R$ 100,00
    expect(f.assinatura.tetoAplicado).toBe(false);
    expect(f.totalCents).toBe(24_990);
  });

  it("3 · Flex com R$ 100.000 → subtotal 649,90, teto corta em 599,90", () => {
    const f = montarFatura({
      condicoes: FLEX,
      vendasElegiveisCents: reaisParaCents("100000.00"),
    });
    expect(f.assinatura.subtotalCents).toBe(64_990);
    expect(f.assinatura.tetoAplicado).toBe(true);
    expect(f.totalCents).toBe(59_990);
  });

  it("4 · Flex no teto + 50 documentos excedentes → R$ 612,40", () => {
    const f = montarFatura({
      condicoes: FLEX,
      vendasElegiveisCents: reaisParaCents("100000.00"),
      franquias: [docs(200, 250)],
    });
    // O teto limita a ASSINATURA, não a fatura: o excedente fiscal entra por
    // fora, senão o cliente no teto consumiria documento de graça.
    expect(f.assinatura.totalCents).toBe(59_990);
    expect(f.excedentes[0].quantidade).toBe(50);
    expect(f.totalCents).toBe(61_240);
  });

  it("5 · Growth com 1.200 documentos → R$ 449,90", () => {
    const f = montarFatura({
      condicoes: GROWTH,
      vendasElegiveisCents: reaisParaCents("80000.00"), // não cobra percentual
      franquias: [docs(1_000, 1_200)],
    });
    expect(f.assinatura.variavelCents).toBe(0);
    expect(f.excedentes[0].totalCents).toBe(5_000); // 200 × R$ 0,25
    expect(f.totalCents).toBe(44_990);
  });

  it("6 · Scale com 2.500 documentos → R$ 824,90", () => {
    const f = montarFatura({
      condicoes: SCALE,
      vendasElegiveisCents: 0,
      franquias: [docs(2_000, 2_500)],
    });
    expect(f.excedentes[0].totalCents).toBe(12_500); // 500 × R$ 0,25
    expect(f.totalCents).toBe(82_490);
  });

  it("7 · Flex com R$ 20.000 em vendas e R$ 2.000 devolvidos → R$ 239,90", () => {
    // A devolução sai da BASE, não da fatura: quem decide o que é elegível é
    // o medidor de vendas, e o motor recebe o líquido.
    const base = reaisParaCents("20000.00") - reaisParaCents("2000.00");
    expect(base).toBe(1_800_000);
    const f = montarFatura({ condicoes: FLEX, vendasElegiveisCents: base });
    expect(f.assinatura.variavelCents).toBe(9_000); // R$ 90,00
    expect(f.totalCents).toBe(23_990);
  });

  it("8 · Focus Growth: 10.000 documentos sobre franquia de 4.000 → R$ 1.322", () => {
    const c = custoFornecedorFiscal({
      mensalidadeCents: 57_200, // R$ 572,00
      franquiaDocumentos: 4_000,
      documentosConsumidos: 10_000,
      custoExcedenteCents: 12.5, // R$ 0,125
    });
    expect(c.excedentes).toBe(6_000);
    expect(c.excedenteCents).toBe(75_000); // R$ 750,00
    expect(c.totalCents).toBe(132_200);
    expect(centsParaBRLSimples(c.totalCents)).toBe("R$ 1.322,00");
  });
});

describe("aritmética em centavos", () => {
  it("0,5% de R$ 20.000 dá exatamente R$ 100,00", () => {
    // Em ponto flutuante isto dá 100.00000000000001.
    expect(aplicarBps(2_000_000, 50)).toBe(10_000);
  });

  it("arredonda meio-para-cima, como a nota fiscal", () => {
    // 0,5% de R$ 1,01 = 0,505 centavo → 1 centavo.
    expect(aplicarBps(101, 50)).toBe(1);
    // 0,5% de R$ 0,99 = 0,495 centavo → 0.
    expect(aplicarBps(99, 50)).toBe(0);
  });

  it("não cobra percentual de base negativa (devolução maior que a venda)", () => {
    const f = calcularAssinatura(FLEX, -500_000);
    expect(f.variavelCents).toBe(0);
    expect(f.totalCents).toBe(14_990);
  });

  it("converte reais para centavos sem float", () => {
    expect(reaisParaCents("149.90")).toBe(14_990);
    expect(reaisParaCents("149,90")).toBe(14_990);
    expect(reaisParaCents("0.1")).toBe(10);
    expect(reaisParaCents("1000")).toBe(100_000);
    expect(reaisParaCents("-20.00")).toBe(-2_000);
  });
});

describe("regras do teto e das franquias", () => {
  it("teto zero significa sem teto", () => {
    const semTeto = { ...FLEX, tetoCents: 0 };
    const f = calcularAssinatura(semTeto, reaisParaCents("1000000.00"));
    expect(f.tetoAplicado).toBe(false);
    expect(f.totalCents).toBe(14_990 + 500_000);
  });

  it("plano fixo ignora as vendas por completo", () => {
    const f = calcularAssinatura(GROWTH, reaisParaCents("500000.00"));
    expect(f.variavelCents).toBe(0);
    expect(f.totalCents).toBe(39_990);
  });

  it("USAGE_BASED não cobra mensalidade", () => {
    const f = calcularAssinatura(
      { estrategia: "USAGE_BASED", mensalidadeCents: 14_990, percentualBps: 50, tetoCents: 0 },
      reaisParaCents("20000.00"),
    );
    expect(f.fixoCents).toBe(0);
    expect(f.totalCents).toBe(0);
  });

  it("franquia não consumida não gera linha", () => {
    expect(calcularExcedente(docs(200, 180))).toBeNull();
    expect(calcularExcedente(docs(200, 200))).toBeNull();
  });

  it("franquia ilimitada (-1) nunca gera excedente", () => {
    expect(calcularExcedente(docs(-1, 99_999))).toBeNull();
  });
});

describe("composição da fatura", () => {
  it("ajuste de crédito reduz o total e aparece como linha", () => {
    const f = montarFatura({
      condicoes: FLEX,
      vendasElegiveisCents: 0,
      ajustes: [{ descricao: "Crédito de devolução do ciclo anterior", totalCents: -5_000 }],
    });
    expect(f.totalCents).toBe(9_990);
    expect(f.ajustes).toHaveLength(1);
  });

  it("desconto é subtraído e fica separado do ajuste", () => {
    const f = montarFatura({
      condicoes: FLEX,
      vendasElegiveisCents: 0,
      descontos: [{ descricao: "Cupom de boas-vindas", totalCents: 2_990 }],
    });
    expect(f.totalCents).toBe(12_000);
  });

  it("fatura nunca fica negativa — o Asaas não aceita", () => {
    const f = montarFatura({
      condicoes: FLEX,
      vendasElegiveisCents: 0,
      ajustes: [{ descricao: "Crédito grande", totalCents: -99_999 }],
    });
    expect(f.totalCents).toBe(0);
  });

  it("adicional entra por fora do teto, como o excedente", () => {
    const f = montarFatura({
      condicoes: FLEX,
      vendasElegiveisCents: reaisParaCents("100000.00"),
      adicionais: [{ descricao: "2 usuários extras", totalCents: 7_980 }],
    });
    expect(f.assinatura.totalCents).toBe(59_990);
    expect(f.totalCents).toBe(67_970);
  });
});
