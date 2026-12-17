import { describe, it, expect } from "vitest";
import {
  aprovadorCobre,
  conferir,
  custoMedio,
  unidadesACobrar,
  estadoAprovacao,
  lerDuplicatas,
  lerItens,
  lerTotais,
  prazosDaCondicao,
  sugerirPedido,
  type ItemConferencia,
  type Tolerancias,
} from "@/lib/endurance/purchase-rules";

const XML = `<nfeProc><NFe><infNFe Id="NFe35261211222333000181550010000012341000012345">
<det nItem="1"><prod><cProd>ABC-1</cProd><cEAN>7891234567895</cEAN><xProd>Cabo flexível 2,5mm</xProd><NCM>85444900</NCM><uCom>rl</uCom><qCom>10.0000</qCom><vUnCom>89.9000</vUnCom><vProd>899.00</vProd></prod></det>
<det nItem="2"><prod><cProd>DJ-20</cProd><cEAN>SEM GTIN</cEAN><xProd>Disjuntor 20A</xProd><NCM>8536.20.00</NCM><uCom>UN</uCom><qCom>5</qCom><vUnCom>18.5</vUnCom><vProd>92.50</vProd></prod></det>
<total><ICMSTot><vProd>991.50</vProd><vFrete>25.00</vFrete><vDesc>10.00</vDesc><vIPI>4.50</vIPI><vST>1.00</vST><vNF>1012.00</vNF></ICMSTot></total>
<cobr><dup><nDup>001</nDup><dVenc>2027-01-10</dVenc><vDup>506.00</vDup></dup><dup><nDup>002</nDup><dVenc>2027-02-10</dVenc><vDup>506.00</vDup></dup></cobr>
</infNFe></NFe></nfeProc>`;

describe("leitura do XML de entrada", () => {
  it("totais: frete, desconto e impostos que somam ao total", () => {
    expect(lerTotais(XML)).toEqual({
      vProd: 991.5,
      vFrete: 25,
      vDesc: 10,
      vImpostos: 5.5,
      vNF: 1012,
    });
  });
  it("duplicatas viram parcelas com vencimento", () => {
    expect(lerDuplicatas(XML)).toEqual([
      { n: "001", venc: "2027-01-10", valor: 506 },
      { n: "002", venc: "2027-02-10", valor: 506 },
    ]);
  });
  it("itens com NCM só dígitos, unidade e GTIN 'SEM GTIN' vazio", () => {
    const it = lerItens(XML);
    expect(it).toHaveLength(2);
    expect(it[0]).toMatchObject({ nItem: 1, cProd: "ABC-1", ean: "7891234567895", ncm: "85444900", unit: "RL", qty: 10, unitCost: 89.9, total: 899 });
    expect(it[1]).toMatchObject({ ean: "", ncm: "85362000" });
  });
  it("nota sem cobrança: nenhuma duplicata (não inventa vencimento)", () => {
    expect(lerDuplicatas("<infNFe></infNFe>")).toEqual([]);
  });
});

const TOL: Tolerancias = { qtdBps: 0, valorBps: 0, bloquearQtd: true, bloquearValor: true };
const item = (o: Partial<ItemConferencia> = {}): ItemConferencia => ({
  id: "i1",
  productId: "p1",
  name: "Cabo",
  qtyNota: 10,
  unitCost: 89.9,
  qtyRecebida: 10,
  avaria: 0,
  ...o,
});
const pedido = (o: Partial<{ qtyAberta: number; unitCost: number }> = {}) => ({
  itens: [
    { orderItemId: "oi1", productId: "p1", name: "Cabo", qtyAberta: 10, unitCost: 89.9, ...o },
  ],
  frete: 25,
  desconto: 10,
});

describe("conferência pedido × nota × recebido", () => {
  it("tudo batendo: nenhuma divergência", () => {
    expect(conferir({ itens: [item()], pedido: pedido(), nota: { frete: 25, desconto: 10 }, tol: TOL })).toEqual([]);
  });
  it("item sem produto vinculado sempre bloqueia", () => {
    const d = conferir({ itens: [item({ productId: null })], nota: { frete: 0, desconto: 0 }, tol: { ...TOL, bloquearQtd: false } });
    expect(d).toEqual([expect.objectContaining({ tipo: "sem_vinculo", bloqueia: true })]);
  });
  it("faltou mercadoria: 'faltante', bloqueia pela regra", () => {
    const d = conferir({ itens: [item({ qtyRecebida: 8 })], nota: { frete: 0, desconto: 0 }, tol: TOL });
    expect(d[0]).toMatchObject({ tipo: "faltante", bloqueia: true });
  });
  it("tolerância de 5% aceita 9,6 de 10", () => {
    const d = conferir({ itens: [item({ qtyRecebida: 9.6 })], nota: { frete: 0, desconto: 0 }, tol: { ...TOL, qtdBps: 500 } });
    expect(d).toEqual([]);
  });
  it("preço da nota acima do pedido é divergência de valor", () => {
    const d = conferir({ itens: [item({ unitCost: 95 })], pedido: pedido(), nota: { frete: 25, desconto: 10 }, tol: TOL });
    expect(d).toEqual([expect.objectContaining({ tipo: "preco_nota_pedido", bloqueia: true })]);
  });
  it("preço ABAIXO do pedido não é problema", () => {
    expect(conferir({ itens: [item({ unitCost: 80 })], pedido: pedido(), nota: { frete: 25, desconto: 10 }, tol: TOL })).toEqual([]);
  });
  it("nota com mais do que o saldo do pedido", () => {
    const d = conferir({ itens: [item({ qtyNota: 12, qtyRecebida: 12 })], pedido: pedido(), nota: { frete: 25, desconto: 10 }, tol: TOL });
    expect(d.map((x) => x.tipo)).toContain("qtd_nota_pedido");
  });
  it("entrega parcial: item do pedido não faturado NÃO bloqueia", () => {
    const ped = { ...pedido(), itens: [...pedido().itens, { orderItemId: "oi2", productId: "p2", name: "Disjuntor", qtyAberta: 5, unitCost: 18.5 }] };
    const d = conferir({ itens: [item()], pedido: ped, nota: { frete: 25, desconto: 10 }, tol: TOL });
    expect(d).toEqual([expect.objectContaining({ tipo: "nao_faturado", bloqueia: false })]);
  });
  it("produto fora do pedido", () => {
    const d = conferir({ itens: [item({ productId: "p9", name: "Outro" })], pedido: pedido(), nota: { frete: 25, desconto: 10 }, tol: TOL });
    expect(d.map((x) => x.tipo)).toEqual(expect.arrayContaining(["fora_do_pedido", "nao_faturado"]));
  });
  it("frete maior e desconto menor que o combinado", () => {
    const d = conferir({ itens: [item()], pedido: pedido(), nota: { frete: 40, desconto: 0 }, tol: TOL });
    expect(d.map((x) => x.tipo).sort()).toEqual(["desconto", "frete"]);
  });
  it("avaria é registrada mas não bloqueia por si", () => {
    const d = conferir({ itens: [item({ avaria: 2 })], nota: { frete: 0, desconto: 0 }, tol: TOL });
    expect(d).toEqual([expect.objectContaining({ tipo: "avaria", bloqueia: false })]);
  });
  it("regra da empresa: divergência de valor só avisa", () => {
    const d = conferir({ itens: [item({ unitCost: 95 })], pedido: pedido(), nota: { frete: 25, desconto: 10 }, tol: { ...TOL, bloquearValor: false } });
    expect(d[0].bloqueia).toBe(false);
  });
});

describe("aprovação de pedido", () => {
  const pol = { exigeAprovacao: true, autoAprovarAte: 500, aprovacoesNecessarias: 2 };
  const d = (decisao: string, approverId: string, min: number) => ({ decisao, approverId, createdAt: new Date(2026, 11, 10, 10, min) });
  it("sem política: dispensada", () => {
    expect(estadoAprovacao(10_000, { ...pol, exigeAprovacao: false }, [])).toBe("dispensada");
  });
  it("abaixo do automático", () => {
    expect(estadoAprovacao(499.99, pol, [])).toBe("automatica");
    expect(estadoAprovacao(500, pol, [])).toBe("automatica");
    expect(estadoAprovacao(500.01, pol, [])).toBe("pendente");
  });
  it("precisa de DOIS aprovadores diferentes", () => {
    expect(estadoAprovacao(1000, pol, [d("aprovado", "u1", 1)])).toBe("pendente");
    expect(estadoAprovacao(1000, pol, [d("aprovado", "u1", 1), d("aprovado", "u1", 2)])).toBe("pendente");
    expect(estadoAprovacao(1000, pol, [d("aprovado", "u1", 1), d("aprovado", "u2", 2)])).toBe("aprovada");
  });
  it("uma reprovação reprova", () => {
    expect(estadoAprovacao(1000, pol, [d("aprovado", "u1", 1), d("reprovado", "u2", 2)])).toBe("reprovada");
  });
  it("pedido ajustado volta a precisar de aprovação (decisões antigas não valem)", () => {
    expect(
      estadoAprovacao(1000, pol, [d("aprovado", "u1", 1), d("aprovado", "u2", 2), d("ajuste", "u3", 3)]),
    ).toBe("pendente");
  });
  it("limite do aprovador", () => {
    expect(aprovadorCobre(0, 1e9)).toBe(true);
    expect(aprovadorCobre(1000, 1000)).toBe(true);
    expect(aprovadorCobre(1000, 1000.01)).toBe(false);
  });
});

describe("sugestão de pedido para a nota", () => {
  const c = (id: string, total: number, produtos: string[]) => ({ id, total, produtos, createdAt: new Date() });
  it("escolhe o pedido com os mesmos produtos e valor próximo", () => {
    const r = sugerirPedido({ total: 1012, produtos: ["p1", "p2"] }, [c("a", 300, ["p3"]), c("b", 1000, ["p1", "p2"])]);
    expect(r?.id).toBe("b");
  });
  it("nada convincente: não sugere", () => {
    expect(sugerirPedido({ total: 1012, produtos: ["p1"] }, [c("a", 50, ["p9"])])).toBeNull();
  });
});

describe("custo médio", () => {
  it("pondera pelo saldo anterior", () => {
    expect(custoMedio(10, 8, 10, 10)).toBe(9);
  });
  it("sem saldo anterior vale o custo da entrada", () => {
    expect(custoMedio(0, 8, 5, 10)).toBe(10);
    expect(custoMedio(-3, 8, 5, 10)).toBe(10);
  });
});

describe("unidadesACobrar", () => {
  it.each([
    [0, 10, 0, 10], // sem nota: cobra tudo
    [5, 5, 5, 5], // nota de 5 já entrou; as outras 5 são novas
    [0, 10, 10, 0], // nota lançada só no financeiro
    [8, 2, 10, 0], // reposição de 2 avariadas já cobradas
    [5, 10, 10, 5], // parte coberta, parte nova
    [12, 3, 10, 3],
  ])("entrou %i, recebe %i, faturado %i → cobra %i", (a, q, f, r) => {
    expect(unidadesACobrar(a, q, f)).toBe(r);
  });
});

describe("condição de pagamento", () => {
  it.each([
    ["30/60 dias", [30, 60]],
    ["28 dias", [28]],
    ["à vista", [0]],
    ["2x 30/60 dias", [30, 60]],
    ["30 dias com 5% de desconto", [30]],
    ["30/60/90", [30, 60, 90]],
    ["a combinar", null],
    ["", null],
  ])("%s", (t, r) => expect(prazosDaCondicao(t)).toEqual(r));

  const dup = (...v: string[]) => v.map((venc, i) => ({ n: String(i + 1), venc, valor: 10 }));
  const roda = (condicao: string, duplicatas: ReturnType<typeof dup>) =>
    conferir({
      itens: [item()],
      pedido: { ...pedido(), condicao },
      nota: { frete: 25, desconto: 10, emissao: "2026-12-01", duplicatas },
      tol: TOL,
    });
  it("vence antes do combinado: avisa sem bloquear", () => {
    const d = roda("30 dias", dup("2026-12-11"));
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ tipo: "condicao_pagamento", bloqueia: false });
  });
  it("menos parcelas que o combinado: avisa", () => expect(roda("30/60 dias", dup("2026-12-31"))).toHaveLength(1));
  it("no prazo, com folga de 3 dias ou depois: nada", () => {
    expect(roda("30 dias", dup("2026-12-29"))).toEqual([]);
    expect(roda("30 dias", dup("2027-01-20"))).toEqual([]);
  });
  it("condição que não se entende ou nota sem duplicata: não inventa", () => {
    expect(roda("a combinar", dup("2026-12-02"))).toEqual([]);
    expect(roda("30 dias", [])).toEqual([]);
  });
});
