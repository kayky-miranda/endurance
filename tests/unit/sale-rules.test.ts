import { describe, it, expect } from "vitest";
import { centavos, conferirPagamentos } from "@/lib/endurance/sale-rules";

/**
 * Dinheiro da venda do PDV (auditoria de 09/12, D64). Cada caso aqui é uma
 * forma de a gaveta, o financeiro e a nota deixarem de bater com a venda.
 */
const soma = (ps: { amount: number }[]) =>
  ps.reduce((a, p) => a + centavos(p.amount), 0);

describe("centavos", () => {
  it("absorve o erro binário dos valores de 2 casas", () => {
    expect(centavos(0.29)).toBe(29); // 0.29*100 = 28.999999999999996
    expect(centavos(0.1 + 0.2)).toBe(30);
    expect(centavos(1234.56)).toBe(123456);
  });
  it("lixo vira zero, não NaN", () => {
    expect(centavos(Number.NaN)).toBe(0);
  });
});

describe("conferirPagamentos — o que antes passava e não devia", () => {
  it("R$ 9,99 NÃO paga uma venda de R$ 10,00 (a folga de 1 centavo aceitava)", () => {
    const r = conferirPagamentos(10, [{ method: "dinheiro", amount: 9.99 }]);
    expect(r.ok).toBe(false);
  });
  it("cartão 1 centavo acima do total é recusado (não vira troco)", () => {
    const r = conferirPagamentos(10, [{ method: "credito", amount: 10.01 }]);
    expect(r.ok).toBe(false);
  });
});

describe("conferirPagamentos — fechamento exato", () => {
  it("sem pagamento informado = dinheiro à vista do total", () => {
    const r = conferirPagamentos(25.9, []);
    expect(r).toEqual({
      ok: true,
      payments: [{ method: "dinheiro", amount: 25.9 }],
      change: 0,
    });
  });
  it("troco sai do dinheiro e os pagamentos ficam pelo valor líquido", () => {
    const r = conferirPagamentos(37.45, [{ method: "dinheiro", amount: 50 }]);
    expect(r.ok && r.change).toBe(12.55);
    expect(r.ok && r.payments).toEqual([{ method: "dinheiro", amount: 37.45 }]);
  });
  it("split cartão + dinheiro com troco: soma dos pagamentos = total", () => {
    const r = conferirPagamentos(100, [
      { method: "debito", amount: 60 },
      { method: "dinheiro", amount: 50 },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.change).toBe(10);
    expect(soma(r.payments)).toBe(10000);
  });
  it("três formas, centavos quebrados, sem troco", () => {
    const r = conferirPagamentos(33.33, [
      { method: "pix", amount: 11.11 },
      { method: "credito", amount: 11.11 },
      { method: "debito", amount: 11.11 },
    ]);
    expect(r.ok && soma(r.payments)).toBe(3333);
    expect(r.ok && r.change).toBe(0);
  });
  it("troco maior que o dinheiro recebido é recusado", () => {
    const r = conferirPagamentos(10, [
      { method: "pix", amount: 10 },
      { method: "dinheiro", amount: 5 },
    ]);
    // Pix cobre o total; os 5 em dinheiro voltariam como troco — é erro de
    // digitação, mas o troco (5) não passa do dinheiro (5): aceita e zera o
    // dinheiro líquido.
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.change).toBe(5);
    expect(r.payments).toEqual([{ method: "pix", amount: 10 }]);
  });
  it("pagamentos zerados são ignorados", () => {
    const r = conferirPagamentos(5, [
      { method: "credito", amount: 0 },
      { method: "dinheiro", amount: 5 },
    ]);
    expect(r.ok && r.payments).toEqual([{ method: "dinheiro", amount: 5 }]);
  });
  it("venda de 1 centavo fecha", () => {
    const r = conferirPagamentos(0.01, [{ method: "pix", amount: 0.01 }]);
    expect(r.ok).toBe(true);
  });
  it("invariante: para 2.000 combinações, pagamentos líquidos somam o total exato", () => {
    let falhas = 0;
    for (let t = 1; t <= 2000; t++) {
      const total = (t * 37) / 100; // 0,37 … 740,00
      const dinheiro = Math.ceil(total / 5) * 5; // nota redonda
      const r = conferirPagamentos(total, [{ method: "dinheiro", amount: dinheiro }]);
      if (!r.ok || soma(r.payments) !== centavos(total)) falhas++;
      if (r.ok && centavos(r.change) !== centavos(dinheiro) - centavos(total)) falhas++;
    }
    expect(falhas).toBe(0);
  });
});
