import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  LIMITACOES_DA_BASE,
  LIMITACAO_DEVOLUCAO,
} from "@/lib/endurance/usage-metering";

/**
 * As ressalvas da base do percentual.
 *
 * `vendasElegiveis` calcula, desde o início, o que a base do percentual NÃO
 * desconta. Essas ressalvas atravessavam a prévia do ciclo inteira e nunca
 * apareciam na tela: o sistema sabia exatamente o que a conta deixa de fora e
 * guardava a informação para si.
 *
 * Num plano que cobra 0,5% do faturamento, "qual faturamento, e o que não
 * entrou no desconto" é a primeira pergunta do cliente. E a direção do erro é
 * a pior possível: o que não é descontado o faz pagar **mais**, não menos.
 *
 * Então o texto deixou de ser detalhe interno — as constantes viraram export e
 * o cartão de prévia as exibe. Estes testes são sobre as constantes REAIS, não
 * sobre uma cópia escrita aqui: a primeira versão deste arquivo afirmava sobre
 * um array literal do próprio teste, e por isso não podia falhar quando o
 * módulo mudasse. Teste que não pode falhar é pior que teste nenhum, porque
 * ocupa o lugar de um.
 */

describe("as ressalvas são parte do contrato com o cliente", () => {
  it("cobre o caminho pelo qual uma venda ainda sai sem baixar a base", () => {
    // Devolução lançada só no estoque: o dinheiro voltou ao cliente final e a
    // base não soube. "Venda desfeita sem nota" deixou de ser ressalva em
    // 09/12 — o cancelamento de venda (D64) registra e desconta.
    expect(LIMITACOES_DA_BASE).toHaveLength(1);
    expect(LIMITACOES_DA_BASE.some((l) => /devolu/i.test(l))).toBe(true);
    expect(LIMITACOES_DA_BASE.some((l) => /desfeita sem nota/i.test(l))).toBe(false);
  });

  it("cada ressalva nomeia a consequência, sem eufemismo", () => {
    // "Pode haver divergência" não serve: o cliente precisa entender que aquele
    // valor está DENTRO da base sobre a qual ele vai pagar percentual.
    for (const l of LIMITACOES_DA_BASE) {
      expect(l, l).toMatch(/não é descontada/);
    }
  });

  it("cada ressalva é frase completa e cabe em tela", () => {
    for (const l of LIMITACOES_DA_BASE) {
      expect(l.endsWith("."), l).toBe(true);
      expect(l.length, l).toBeGreaterThan(40);
      expect(l.length, l).toBeLessThan(160);
    }
  });

  it("nenhuma se repete — a lista vai para a tela como está", () => {
    expect(new Set(LIMITACOES_DA_BASE).size).toBe(LIMITACOES_DA_BASE.length);
  });

  it("a lista agregada e as constantes individuais não divergem", () => {
    // Duas fontes para o mesmo texto é como a redação da tela e a do relatório
    // se separam. `LIMITACOES_DA_BASE` é a única que a medição usa.
    expect([...LIMITACOES_DA_BASE]).toEqual([LIMITACAO_DEVOLUCAO]);
  });

  it("a medição devolve exatamente estas, não uma cópia paralela", () => {
    // `vendasElegiveis` precisa de banco, então o que se confere aqui é que ela
    // monta a lista a partir da constante exportada em vez de repetir o texto
    // — que é o que fazia antes, e era como a tela e a medição podiam divergir.
    const src = readFileSync("lib/endurance/usage-metering.ts", "utf8");
    expect(src).toMatch(/limitacoes:\s*\[\.\.\.LIMITACOES_DA_BASE\]/);
  });
});

describe("a tela mostra o que a medição calculou", () => {
  it("o cartão de prévia renderiza as ressalvas", () => {
    // O defeito que isto guarda não é de cálculo: é o dado existir, estar
    // correto, e nunca chegar a quem paga. Um teste de unidade do cálculo
    // passava com a tela vazia.
    const card = readFileSync(
      "app/espaco/[slug]/assinatura/cycle-preview-card.tsx",
      "utf8",
    );
    expect(card).toMatch(/p\.limitacoes/);
    expect(card).toMatch(/limitacoes\.map/);
  });

  it("só aparece quando há percentual — plano fixo não tem base", () => {
    const card = readFileSync(
      "app/espaco/[slug]/assinatura/cycle-preview-card.tsx",
      "utf8",
    );
    expect(card).toMatch(/p\.temPercentual && p\.limitacoes\.length > 0/);
  });
});

describe("a direção do erro", () => {
  it("o que não é descontado aumenta a base, nunca diminui", () => {
    // Guarda de raciocínio: se algum dia uma ressalva passar a descrever algo
    // que REDUZ a base indevidamente, o risco troca de lado (nós perdemos
    // receita em vez de o cliente pagar demais) e o título da tela — "O que
    // esta base ainda não desconta" — deixa de ser verdade.
    const base = 1_000_000; // R$ 10.000,00 em centavos
    const devolvidoSemRegistro = 100_000; // R$ 1.000,00 que voltaram ao cliente
    const bps = 50; // 0,5%

    const cobradoHoje = Math.round((base * bps) / 10_000);
    const cobradoSeDescontasse = Math.round(
      ((base - devolvidoSemRegistro) * bps) / 10_000,
    );

    expect(cobradoHoje).toBeGreaterThan(cobradoSeDescontasse);
    // R$ 50,00 contra R$ 45,00 — o cliente paga R$ 5,00 a mais.
    expect(cobradoHoje - cobradoSeDescontasse).toBe(500);
  });
});
