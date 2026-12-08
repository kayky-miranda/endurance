import { describe, it, expect } from "vitest";
import { dhEmiBrasilia } from "@/lib/endurance/fiscal-datetime";
import { buildFocusNfcePayload } from "@/lib/endurance/fiscal-providers/focus-nfe";
import type { NfceEmitInput } from "@/lib/endurance/fiscal-provider";

describe("dhEmiBrasilia", () => {
  it("escreve o relógio de Brasília, não o UTC com -03:00 colado", () => {
    // 10:00 em Brasília é 13:00 UTC.
    expect(dhEmiBrasilia(new Date("2026-06-13T13:00:00Z"))).toBe(
      "2026-06-13T10:00:00-03:00",
    );
  });

  it("descreve o MESMO instante (senão a SEFAZ vê a nota no futuro — rejeição 703)", () => {
    const agora = new Date("2026-12-08T02:25:50.827Z");
    const texto = dhEmiBrasilia(agora);
    expect(Math.abs(new Date(texto).getTime() - agora.getTime())).toBeLessThan(1000);
  });

  it("vira o dia corretamente perto da meia-noite", () => {
    // 02:25 UTC do dia 8 ainda é 23:25 do dia 7 em Brasília.
    expect(dhEmiBrasilia(new Date("2026-12-08T02:25:50Z"))).toBe(
      "2026-12-07T23:25:50-03:00",
    );
  });

  it("o payload do Focus usa esse formato em data_emissao", () => {
    const emissao = new Date("2026-06-13T13:00:00Z");
    const p = buildFocusNfcePayload({
      ref: "r",
      ambiente: "homologacao",
      emissao,
      emit: { cnpj: "11222333000181", ie: "1", crt: "1", uf: "SP" },
      tributacao: {
        cfopPadrao: "5102", icmsOrigem: "0", csosn: "102", cstIcms: "00",
        pisSituacao: "07", cofinsSituacao: "07", finalidade: "1",
        consumidorFinal: "1", presencaComprador: "1",
      },
      naturezaOperacao: "Venda",
      dest: null,
      itens: [{ codigo: "1", descricao: "x", ncm: "22021000", cfop: "5102", unidade: "UN", quantidade: 1, valorUnitario: 1 }],
      pagamentos: [{ metodo: "dinheiro", valor: 1 }],
      subtotal: 1, desconto: 0, total: 1,
    } as NfceEmitInput);
    expect(p.data_emissao).toBe("2026-06-13T10:00:00-03:00");
    expect(new Date(p.data_emissao).getTime()).toBe(emissao.getTime());
  });
});
