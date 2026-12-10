/**
 * Regras PURAS de dinheiro da venda do PDV — sem banco, testáveis.
 *
 * Tudo em CENTAVOS INTEIROS. A versão anterior comparava em reais com uma
 * folga de R$ 0,01 (`pago + 0,01 < total`), e a folga aceitava exatamente
 * aquilo que devia barrar: venda de R$ 10,00 paga com R$ 9,99 passava. A venda
 * ficava com total 10,00 e o recebível e a gaveta com 9,99 — R$ 0,01 de
 * divergência por venda entre vendas, financeiro e caixa.
 */

/**
 * Reais → centavos inteiros. Os valores do PDV já têm 2 casas (Decimal(12,2)
 * no banco, 2 casas na digitação); `Math.round` absorve o erro binário
 * (0,29 × 100 = 28,999999999999996 → 29).
 */
export function centavos(reais: number): number {
  return Math.round((Number(reais) || 0) * 100);
}

export interface Pagamento {
  method: string;
  amount: number;
}

export type ConferenciaPagamentos =
  | { ok: true; payments: Pagamento[]; change: number }
  | { ok: false; error: string };

/**
 * Confere os pagamentos contra o total e calcula o troco.
 *
 *  - Nenhum pagamento informado = dinheiro à vista do total (comportamento
 *    histórico do PDV).
 *  - Pago < total (em centavos) → recusa. Sem folga.
 *  - Troco só sai do dinheiro: cartão/PIX acima do total é erro de digitação.
 *  - Os pagamentos voltam pelo valor LÍQUIDO (o que fica na gaveta): o troco
 *    é abatido das parcelas em dinheiro. Assim gaveta, recebíveis e nota fiscal
 *    somam exatamente o total.
 */
export function conferirPagamentos(
  total: number,
  informados: Pagamento[],
): ConferenciaPagamentos {
  const totalC = centavos(total);
  const lista = informados
    .map((p) => ({ method: p.method, c: centavos(p.amount) }))
    .filter((p) => p.c > 0);

  if (lista.length === 0)
    return {
      ok: true,
      payments: totalC > 0 ? [{ method: "dinheiro", amount: totalC / 100 }] : [],
      change: 0,
    };

  const pagoC = lista.reduce((a, p) => a + p.c, 0);
  if (pagoC < totalC)
    return { ok: false, error: "Pagamento insuficiente para o total." };

  const dinheiroC = lista
    .filter((p) => p.method === "dinheiro")
    .reduce((a, p) => a + p.c, 0);
  const outrosC = pagoC - dinheiroC;
  if (outrosC > totalC)
    return {
      ok: false,
      error:
        "Cartão/Pix somam mais que o total da venda — confira as formas de pagamento (alguma foi adicionada duas vezes?).",
    };

  const trocoC = pagoC - totalC;
  if (trocoC > dinheiroC)
    return {
      ok: false,
      error: "Troco maior que o recebido em dinheiro — ajuste os valores.",
    };

  let abater = trocoC;
  const liquidos = lista
    .map((p) => {
      if (p.method !== "dinheiro" || abater <= 0) return p;
      const d = Math.min(p.c, abater);
      abater -= d;
      return { ...p, c: p.c - d };
    })
    .filter((p) => p.c > 0)
    .map((p) => ({ method: p.method, amount: p.c / 100 }));

  return { ok: true, payments: liquidos, change: trocoC / 100 };
}
