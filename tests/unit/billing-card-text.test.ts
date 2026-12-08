import { describe, it, expect } from "vitest";
import { textoDoCartao, nomeDaBandeira } from "@/lib/endurance/billing-card-text";

const AGORA = new Date("2026-12-08T12:00:00Z");
const base = {
  temCartao: true,
  cardBrand: "VISA",
  cardLast4: "4242",
  primeiraCobrancaEm: "2026-12-15T12:00:00Z",
  status: "trialing",
};

describe("textoDoCartao", () => {
  it("em teste: cartão, data da primeira cobrança e o aviso de cancelamento", () => {
    const t = textoDoCartao(base, AGORA);
    expect(t.titulo).toBe("Visa final 4242");
    expect(t.primeiraCobranca).toMatch(/^Primeira cobrança em 15 de dez\.? de 2026$/);
    expect(t.avisoDoTeste).toMatch(/^Cancelando antes de 15 de dez\.? de 2026, nada é cobrado\.$/);
  });

  it("sem cartão: diz que não há, e não promete data", () => {
    const t = textoDoCartao({ ...base, temCartao: false }, AGORA);
    expect(t).toEqual({
      titulo: "Nenhum cartão cadastrado",
      primeiraCobranca: null,
      avisoDoTeste: null,
    });
  });

  it("primeira cobrança já passou: não fala mais dela", () => {
    const t = textoDoCartao(
      { ...base, status: "active", primeiraCobrancaEm: "2026-11-01T12:00:00Z" },
      AGORA,
    );
    expect(t.titulo).toBe("Visa final 4242");
    expect(t.primeiraCobranca).toBeNull();
    expect(t.avisoDoTeste).toBeNull();
  });

  it("assinante ativo com data futura: mostra a data, sem o aviso do teste", () => {
    const t = textoDoCartao({ ...base, status: "active" }, AGORA);
    expect(t.primeiraCobranca).not.toBeNull();
    expect(t.avisoDoTeste).toBeNull();
  });

  it("sem os dígitos finais: não inventa número", () => {
    expect(textoDoCartao({ ...base, cardLast4: "" }, AGORA).titulo).toBe("Cartão cadastrado");
  });

  it("nunca mostra mais que 4 dígitos", () => {
    expect(textoDoCartao({ ...base, cardLast4: "4111111111114242" }, AGORA).titulo).toBe(
      "Visa final 4242",
    );
  });

  it("a data é a do relógio de Brasília, não a do servidor em UTC", () => {
    // 02:00 UTC do dia 15 ainda é dia 14 em Brasília.
    const t = textoDoCartao({ ...base, primeiraCobrancaEm: "2026-12-15T02:00:00Z" }, AGORA);
    expect(t.primeiraCobranca).toMatch(/14 de dez/);
  });
});

describe("nomeDaBandeira", () => {
  it("normaliza o que o Asaas devolve", () => {
    expect(nomeDaBandeira("MASTERCARD")).toBe("Mastercard");
    expect(nomeDaBandeira("amex")).toBe("American Express");
    expect(nomeDaBandeira("")).toBe("Cartão");
    expect(nomeDaBandeira("NOVA")).toBe("NOVA");
  });
});
