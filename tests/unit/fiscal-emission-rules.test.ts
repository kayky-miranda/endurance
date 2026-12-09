import { describe, it, expect } from "vitest";
import {
  classificarFalha,
  cpfValido,
  docDaNota,
  escolherModelo,
  MAX_TENTATIVAS_AUTOMATICAS,
  mensagemParaOperador,
  normalizarDocConsumidor,
  podeProcessar,
  proximaTentativaEm,
  refDoProvedor,
  statusAposFalha,
  travaVencida,
  LOCK_TTL_MS,
} from "@/lib/endurance/fiscal-emission-rules";
import { statusDaCentral, whereDaCentral } from "@/lib/endurance/fiscal-service";

// CPF e CNPJ de teste com dígitos verificadores válidos (gerados, não reais).
const CPF_OK = "52998224725";
const CNPJ_OK = "11222333000181";

describe("escolherModelo — qual documento a venda pede", () => {
  it("consumidor sem documento → NFC-e", () => {
    expect(escolherModelo("")).toEqual({ ok: true, modelo: "65" });
    expect(escolherModelo(null)).toEqual({ ok: true, modelo: "65" });
  });
  it("CPF → NFC-e", () => {
    expect(escolherModelo("529.982.247-25")).toEqual({ ok: true, modelo: "65" });
  });
  it("CNPJ → NF-e (a SEFAZ recusa NFC-e para pessoa jurídica)", () => {
    expect(escolherModelo("11.222.333/0001-81")).toEqual({ ok: true, modelo: "55" });
  });
  it("documento que não é CPF nem CNPJ é erro, não nota", () => {
    const r = escolherModelo("1234");
    expect(r.ok).toBe(false);
  });
});

describe("CPF/CNPJ na nota — validação do caixa", () => {
  it("vazio é válido (consumidor não identificado)", () => {
    expect(normalizarDocConsumidor("")).toEqual({ ok: true, doc: "" });
    expect(normalizarDocConsumidor(undefined)).toEqual({ ok: true, doc: "" });
  });
  it("aceita CPF com máscara e grava só os dígitos", () => {
    expect(normalizarDocConsumidor("529.982.247-25")).toEqual({
      ok: true,
      doc: CPF_OK,
    });
  });
  it("recusa CPF com dígito verificador errado", () => {
    const r = normalizarDocConsumidor("529.982.247-24");
    expect(r.ok).toBe(false);
  });
  it("recusa CPF de dígitos repetidos", () => {
    expect(cpfValido("11111111111")).toBe(false);
  });
  it("aceita CNPJ válido e recusa inválido", () => {
    expect(normalizarDocConsumidor(CNPJ_OK)).toEqual({ ok: true, doc: CNPJ_OK });
    expect(normalizarDocConsumidor("11222333000180").ok).toBe(false);
  });
  it("recusa tamanho que não é CPF nem CNPJ", () => {
    expect(normalizarDocConsumidor("123456").ok).toBe(false);
  });
});

describe("docDaNota — o digitado no caixa vence o cadastro", () => {
  it("usa o do caixa quando houver", () => {
    expect(docDaNota(CPF_OK, "98765432100")).toBe(CPF_OK);
  });
  it("cai no do cadastro do cliente", () => {
    expect(docDaNota("", "529.982.247-25")).toBe(CPF_OK);
  });
  it("nenhum dos dois → vazio", () => {
    expect(docDaNota(null, undefined)).toBe("");
  });
});

describe("falha transitória × falha que pede ação", () => {
  it("comunicação/processando é transitória e vira 'erro' com nova tentativa", () => {
    const n = classificarFalha({ ok: false, retry: true, error: "timeout" });
    expect(n).toBe("transitoria");
    expect(statusAposFalha(n)).toBe("erro");
    const agora = new Date("2026-12-09T12:00:00Z");
    expect(proximaTentativaEm(n, 1, agora)?.toISOString()).toBe(
      "2026-12-09T12:01:00.000Z",
    );
  });
  it("rejeição pede ação: 'rejeitada' e nenhuma tentativa automática", () => {
    const n = classificarFalha({ ok: false, error: "Rejeição 778: NCM inexistente" });
    expect(n).toBe("acao");
    expect(statusAposFalha(n)).toBe("rejeitada");
    expect(proximaTentativaEm(n, 1)).toBeNull();
  });
  it("a espera cresce e para depois do limite", () => {
    const agora = new Date("2026-12-09T12:00:00Z");
    const min = (t: number) =>
      (proximaTentativaEm("transitoria", t, agora)!.getTime() - agora.getTime()) /
      60_000;
    expect(min(1)).toBe(1);
    expect(min(2)).toBe(2);
    expect(min(3)).toBe(5);
    expect(min(2)).toBeLessThan(min(5));
    expect(proximaTentativaEm("transitoria", MAX_TENTATIVAS_AUTOMATICAS, agora)).toBeNull();
  });
});

describe("trava e permissão de processar — contra emissão duplicada", () => {
  it("trava recente segura; trava vencida libera", () => {
    const agora = new Date("2026-12-09T12:00:00Z");
    expect(travaVencida(new Date(agora.getTime() - 30_000), agora)).toBe(false);
    expect(travaVencida(new Date(agora.getTime() - LOCK_TTL_MS - 1), agora)).toBe(true);
    expect(travaVencida(null, agora)).toBe(true);
  });
  it("o automático nunca reenvia rejeição; o manual pode", () => {
    expect(podeProcessar("rejeitada", "auto")).toBe(false);
    expect(podeProcessar("rejeitada", "manual")).toBe(true);
  });
  it("pendente e erro podem ser transmitidos pelos dois caminhos", () => {
    for (const o of ["auto", "manual"] as const) {
      expect(podeProcessar("pendente", o)).toBe(true);
      expect(podeProcessar("erro", o)).toBe(true);
    }
  });
  it("autorizada e processando nunca são pegas por quem chega depois", () => {
    expect(podeProcessar("autorizada", "manual")).toBe(false);
    expect(podeProcessar("processando", "manual")).toBe(false);
  });
});

describe("referência no provedor", () => {
  it("1ª emissão usa o id da venda (compatível com notas antigas)", () => {
    expect(refDoProvedor("venda1", 1)).toBe("venda1");
  });
  it("reemissão após cancelamento usa referência nova", () => {
    expect(refDoProvedor("venda1", 2)).toBe("venda1-2");
  });
});

describe("mensagem para o operador", () => {
  it("autorizada traz o número", () => {
    expect(mensagemParaOperador("autorizada", "65", 42)).toBe(
      "NFC-e nº 42 autorizada.",
    );
  });
  it("sem comunicação diz que a venda está registrada e que haverá reenvio", () => {
    const m = mensagemParaOperador("erro", "65");
    expect(m).toMatch(/reenviada automaticamente/);
    expect(m).toMatch(/venda está registrada/);
  });
  it("rejeitada traz o motivo", () => {
    expect(mensagemParaOperador("rejeitada", "55", null, "Falta IE")).toBe(
      "NF-e não emitida: Falta IE",
    );
  });
});

describe("central fiscal — status combinado e filtros", () => {
  it("documento autorizado é a verdade final", () => {
    expect(statusDaCentral({ status: "autorizada" }, { status: "erro" })).toBe(
      "autorizada",
    );
  });
  it("sem documento, vale a fila", () => {
    expect(statusDaCentral(null, { status: "rejeitada" })).toBe("rejeitada");
    expect(statusDaCentral(null, { status: "processando" })).toBe("processando");
  });
  it("nota cancelada com reemissão em andamento mostra a reemissão", () => {
    expect(statusDaCentral({ status: "cancelada" }, { status: "erro" })).toBe(
      "erro",
    );
    expect(statusDaCentral({ status: "cancelada" }, { status: "cancelada" })).toBe(
      "cancelada",
    );
  });
  it("venda sem fila e sem documento", () => {
    expect(statusDaCentral(null, null)).toBe("sem_nota");
  });
  it("todo filtro começa pela empresa (isolamento)", () => {
    const w = whereDaCentral("org-a", { status: "rejeitada", q: "ana" });
    const and = (w.AND as object[]) ?? [];
    expect(and[0]).toEqual({ organizationId: "org-a" });
  });
  it("período é o dia de Brasília (−03:00), fim exclusivo no dia seguinte", () => {
    const w = whereDaCentral("org-a", { de: "2026-12-01", ate: "2026-12-01" });
    const periodo = (w.AND as { createdAt?: { gte: Date; lt: Date } }[]).find(
      (c) => c.createdAt,
    )!;
    expect(periodo.createdAt!.gte.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(periodo.createdAt!.lt.toISOString()).toBe("2026-12-02T03:00:00.000Z");
  });
  it("data mal formada é ignorada em vez de quebrar a consulta", () => {
    const w = whereDaCentral("org-a", { de: "ontem" });
    expect((w.AND as object[]).length).toBe(1);
  });
});
