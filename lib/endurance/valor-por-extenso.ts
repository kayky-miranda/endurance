/**
 * Valor em reais por extenso, para recibo.
 *
 * Recebe CENTAVOS inteiros (o dinheiro do sistema nunca passa por ponto
 * flutuante). Cobre até 999.999.999,99 — muito acima de qualquer atendimento;
 * acima disso devolve só os algarismos em vez de inventar uma grafia.
 *
 * Regras do português que costumam sair erradas, e que os testes travam:
 *   - "cem" sozinho, "cento e…" acompanhado;
 *   - "um mil" não existe: é "mil";
 *   - "de reais" depois de milhão/milhões redondo ("um milhão de reais");
 *   - "e" entre os grupos só quando o grupo seguinte é < 100 ou centena redonda
 *     ("mil e duzentos", mas "mil duzentos e trinta").
 */

const UNIDADES = [
  "zero",
  "um",
  "dois",
  "três",
  "quatro",
  "cinco",
  "seis",
  "sete",
  "oito",
  "nove",
  "dez",
  "onze",
  "doze",
  "treze",
  "quatorze",
  "quinze",
  "dezesseis",
  "dezessete",
  "dezoito",
  "dezenove",
];
const DEZENAS = [
  "",
  "",
  "vinte",
  "trinta",
  "quarenta",
  "cinquenta",
  "sessenta",
  "setenta",
  "oitenta",
  "noventa",
];
const CENTENAS = [
  "",
  "cento",
  "duzentos",
  "trezentos",
  "quatrocentos",
  "quinhentos",
  "seiscentos",
  "setecentos",
  "oitocentos",
  "novecentos",
];

/** 1..999 por extenso. */
function ate999(n: number): string {
  if (n === 100) return "cem";
  const c = Math.floor(n / 100);
  const resto = n % 100;
  const partes: string[] = [];
  if (c > 0) partes.push(CENTENAS[c]);
  if (resto > 0) {
    if (resto < 20) partes.push(UNIDADES[resto]);
    else {
      const d = Math.floor(resto / 10);
      const u = resto % 10;
      partes.push(u ? `${DEZENAS[d]} e ${UNIDADES[u]}` : DEZENAS[d]);
    }
  }
  return partes.join(" e ");
}

/** O grupo pede "e" antes dele? (< 100, ou centena redonda) */
const pedeE = (n: number) => n > 0 && (n < 100 || n % 100 === 0);

/** Inteiro 0..999.999.999 por extenso. */
export function inteiroPorExtenso(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999_999_999) return String(n);
  if (n === 0) return "zero";

  const milhoes = Math.floor(n / 1_000_000);
  const milhares = Math.floor((n % 1_000_000) / 1000);
  const unidades = n % 1000;

  const grupos: { texto: string; valor: number }[] = [];
  if (milhoes)
    grupos.push({
      texto: `${ate999(milhoes)} ${milhoes === 1 ? "milhão" : "milhões"}`,
      valor: milhoes,
    });
  if (milhares)
    grupos.push({
      texto: milhares === 1 ? "mil" : `${ate999(milhares)} mil`,
      valor: milhares,
    });
  if (unidades) grupos.push({ texto: ate999(unidades), valor: unidades });

  let out = grupos[0].texto;
  for (let i = 1; i < grupos.length; i++) {
    // O "e" de ligação olha o ÚLTIMO grupo: "mil e duzentos", "um milhão e cem".
    const ultimo = i === grupos.length - 1;
    const sep = ultimo && pedeE(grupos[i].valor) ? " e " : " ";
    out += sep + grupos[i].texto;
  }
  return out;
}

/** Centavos inteiros → "duzentos e cinquenta reais e trinta centavos". */
export function valorPorExtenso(centavos: number): string {
  if (!Number.isInteger(centavos) || centavos < 0) return "";
  const reais = Math.floor(centavos / 100);
  const cents = centavos % 100;
  if (reais > 999_999_999) return "";

  const partes: string[] = [];
  if (reais > 0) {
    const redondoEmMilhao = reais >= 1_000_000 && reais % 1_000_000 === 0;
    partes.push(
      `${inteiroPorExtenso(reais)}${redondoEmMilhao ? " de" : ""} ${reais === 1 ? "real" : "reais"}`,
    );
  }
  if (cents > 0)
    partes.push(
      `${inteiroPorExtenso(cents)} ${cents === 1 ? "centavo" : "centavos"}`,
    );
  if (partes.length === 0) return "zero real";
  return partes.join(" e ");
}
