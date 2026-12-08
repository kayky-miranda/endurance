import { describe, it, expect } from "vitest";
import {
  valorPorExtenso,
  inteiroPorExtenso,
} from "@/lib/endurance/valor-por-extenso";

describe("valorPorExtenso", () => {
  it.each([
    [100, "um real"],
    [200, "dois reais"],
    [1, "um centavo"],
    [50, "cinquenta centavos"],
    [8000, "oitenta reais"],
    [10000, "cem reais"],
    [10100, "cento e um reais"],
    [25030, "duzentos e cinquenta reais e trinta centavos"],
    [100000, "mil reais"],
    [120000, "mil e duzentos reais"],
    [123000, "mil duzentos e trinta reais"],
    [100500, "mil e cinco reais"],
    [250000, "dois mil e quinhentos reais"],
    [
      1999999,
      "dezenove mil novecentos e noventa e nove reais e noventa e nove centavos",
    ],
    [100000000, "um milhão de reais"],
    [200000000, "dois milhões de reais"],
    [100010000, "um milhão e cem reais"],
    [0, "zero real"],
  ])("%i centavos → %s", (c, txt) => {
    expect(valorPorExtenso(c)).toBe(txt);
  });

  it("recusa o que não é centavo inteiro em vez de grafar errado", () => {
    expect(valorPorExtenso(12.5)).toBe("");
    expect(valorPorExtenso(-100)).toBe("");
  });
});

describe("inteiroPorExtenso", () => {
  it.each([
    [11, "onze"],
    [16, "dezesseis"],
    [21, "vinte e um"],
    [99, "noventa e nove"],
    [115, "cento e quinze"],
    [1001, "mil e um"],
    [21000, "vinte e um mil"],
  ])("%i → %s", (n, txt) => {
    expect(inteiroPorExtenso(n)).toBe(txt);
  });
});
