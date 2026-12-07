import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Escrita do catálogo comercial.
 *
 * O que estes testes guardam não é a aritmética — é a regra que torna
 * seguro deixar alguém mudar preço sem deploy: **versão em vigor não se
 * edita**. Sem ela, o painel é um jeito de reprecificar cliente antigo por
 * engano, sem rastro.
 */

const { prisma, contratoVigente } = vi.hoisted(() => ({
  prisma: {
    plan: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    planVersion: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    subscription: { groupBy: vi.fn(), count: vi.fn() },
    $transaction: vi.fn(),
  },
  contratoVigente: vi.fn(),
}));

// `plan-admin` importa `prismaAdmin` (atravessa o RLS de propósito: ver o
// cabeçalho do módulo). O mock cobre os dois nomes.
vi.mock("@/lib/db", () => ({ prisma, prismaAdmin: prisma }));
vi.mock("@/lib/endurance/fiscal-supplier", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, contratoVigente };
});

import {
  validarDados,
  avisosDosDados,
  conferirExcedente,
  situacaoDaVersao,
  versaoEditavel,
  criarPlano,
  novaVersao,
  editarVersao,
  alterarStatusDoPlano,
  listarPlanosAdmin,
  type DadosDaVersao,
} from "@/lib/endurance/plan-admin";

const FLEX: DadosDaVersao = {
  estrategia: "HYBRID",
  mensalidadeCents: 14_990,
  percentualBps: 50,
  tetoCents: 59_990,
  seats: 3,
  extraSeatCents: 3_990,
  aiCredits: 150,
  fiscalDocs: 200,
  fiscalOverageCents: 25,
  adds: [],
  highlights: [],
  notes: "",
};

const CONTRATO = {
  id: "c1",
  provider: "focusnfe",
  plano: "Start",
  mensalidadeCents: 9_900,
  franquiaDocumentos: 1_000,
  custoExcedenteMillicents: 12_500, // R$ 0,125
  contratado: false,
  vigenteDe: new Date("2026-01-01"),
  vigenteAte: null,
  notes: "",
};

beforeEach(() => {
  vi.clearAllMocks();
  contratoVigente.mockResolvedValue(CONTRATO);
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
});

describe("validarDados", () => {
  it("aceita o Flex do escopo", () => {
    expect(validarDados(FLEX)).toBeNull();
  });

  it("recusa FIXED com percentual, que o motor ignoraria em silêncio", () => {
    // Este é o erro caro: o administrador acha que configurou 0,5% de receita
    // variável, calcularAssinatura não lê o campo, e a fatura sai sem ela.
    expect(
      validarDados({ ...FLEX, estrategia: "FIXED" }),
    ).toMatch(/não cobra percentual/);
  });

  it("recusa USAGE_BASED com mensalidade, pelo mesmo motivo", () => {
    expect(
      validarDados({ ...FLEX, estrategia: "USAGE_BASED", percentualBps: 50 }),
    ).toMatch(/não cobra mensalidade/);
  });

  it("recusa teto abaixo da mensalidade", () => {
    expect(validarDados({ ...FLEX, tetoCents: 9_900 })).toMatch(/Teto abaixo/);
  });

  it("recusa centavo fracionado", () => {
    expect(validarDados({ ...FLEX, mensalidadeCents: 149.9 })).toMatch(
      /inteiro de centavos/,
    );
  });

  it("recusa percentual acima de 100%", () => {
    expect(validarDados({ ...FLEX, percentualBps: 10_001 })).toMatch(/0 e 10000/);
  });

  it("aceita -1 em franquia como sem teto, mas não -2", () => {
    expect(validarDados({ ...FLEX, fiscalDocs: -1 })).toBeNull();
    expect(validarDados({ ...FLEX, fiscalDocs: -2 })).toMatch(/Documentos/);
  });
});

describe("avisosDosDados", () => {
  it("avisa que 0 assentos é ilimitado, não zero", () => {
    expect(avisosDosDados({ ...FLEX, seats: 0 }).join(" ")).toMatch(/ILIMITADO/);
  });

  it("avisa HYBRID sem percentual", () => {
    expect(
      avisosDosDados({ ...FLEX, percentualBps: 0 }).join(" "),
    ).toMatch(/igual a um plano FIXED/);
  });

  it("não inventa aviso para a configuração do escopo", () => {
    expect(avisosDosDados(FLEX)).toEqual([]);
  });
});

describe("conferirExcedente", () => {
  it("recusa preço abaixo do custo do fornecedor", async () => {
    // Custo R$ 0,125 → 12 centavos arredondado para baixo na comparação.
    const r = await conferirExcedente(10);
    expect(r.erro).toMatch(/abaixo do custo/);
  });

  it("avisa entre o custo e a margem mínima de 2×", async () => {
    const r = await conferirExcedente(15);
    expect(r.erro).toBeUndefined();
    expect(r.aviso).toMatch(/margem mínima/);
  });

  it("libera o R$ 0,25 do escopo", async () => {
    expect(await conferirExcedente(25)).toEqual({});
  });

  it("sem contrato cadastrado não inventa piso", async () => {
    contratoVigente.mockResolvedValue(null);
    expect(await conferirExcedente(1)).toEqual({});
  });
});

describe("situacaoDaVersao", () => {
  const em = new Date("2026-06-15T12:00:00Z");

  it("início no futuro é rascunho", () => {
    expect(
      situacaoDaVersao({ effectiveFrom: new Date("2026-07-01"), effectiveTo: null }, em),
    ).toBe("rascunho");
  });

  it("sem fim e já começada é vigente", () => {
    expect(
      situacaoDaVersao({ effectiveFrom: new Date("2026-01-01"), effectiveTo: null }, em),
    ).toBe("vigente");
  });

  it("fim no passado é encerrada", () => {
    expect(
      situacaoDaVersao(
        { effectiveFrom: new Date("2026-01-01"), effectiveTo: new Date("2026-03-01") },
        em,
      ),
    ).toBe("encerrada");
  });

  it("fim no futuro ainda é vigente", () => {
    expect(
      situacaoDaVersao(
        { effectiveFrom: new Date("2026-01-01"), effectiveTo: new Date("2026-09-01") },
        em,
      ),
    ).toBe("vigente");
  });
});

describe("versaoEditavel", () => {
  const em = new Date("2026-06-15T12:00:00Z");

  it("rascunho sem contrato é editável", () => {
    expect(
      versaoEditavel(
        { effectiveFrom: new Date("2026-07-01"), effectiveTo: null, contratos: 0 },
        em,
      ).editavel,
    ).toBe(true);
  });

  it("vigente NÃO é editável — manda criar versão nova", () => {
    const r = versaoEditavel(
      { effectiveFrom: new Date("2026-01-01"), effectiveTo: null, contratos: 0 },
      em,
    );
    expect(r.editavel).toBe(false);
    expect(r.motivo).toMatch(/Crie uma versão nova/);
  });

  it("encerrada NÃO é editável, é histórico de contrato", () => {
    const r = versaoEditavel(
      {
        effectiveFrom: new Date("2026-01-01"),
        effectiveTo: new Date("2026-03-01"),
        contratos: 7,
      },
      em,
    );
    expect(r.editavel).toBe(false);
    expect(r.motivo).toMatch(/histórico/);
  });

  it("rascunho com assinatura vinculada também não é editável", () => {
    const r = versaoEditavel(
      { effectiveFrom: new Date("2026-07-01"), effectiveTo: null, contratos: 2 },
      em,
    );
    expect(r.editavel).toBe(false);
    expect(r.motivo).toMatch(/2 assinatura/);
  });
});

describe("criarPlano", () => {
  it("nasce em draft, sem versão e portanto sem preço", async () => {
    prisma.plan.findUnique.mockResolvedValue(null);
    const r = await criarPlano({ id: "Scale", name: "Scale" });
    expect(r.ok).toBe(true);
    expect(prisma.plan.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ id: "scale", status: "draft" }),
      }),
    );
  });

  it("recusa id com espaço ou acento", async () => {
    prisma.plan.findUnique.mockResolvedValue(null);
    const r = await criarPlano({ id: "plano básico", name: "X" });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/minúsculas/) });
    expect(prisma.plan.create).not.toHaveBeenCalled();
  });

  it("recusa id já existente em vez de sobrescrever um plano em produção", async () => {
    prisma.plan.findUnique.mockResolvedValue({ id: "flex" });
    const r = await criarPlano({ id: "flex", name: "Flex 2" });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/Já existe/) });
  });
});

describe("novaVersao", () => {
  beforeEach(() => {
    prisma.plan.findUnique.mockResolvedValue({ id: "flex", name: "Flex" });
    prisma.planVersion.create.mockResolvedValue({ id: "pv2", version: 2 });
  });

  it("numera a seguinte e encerra a anterior NA MESMA data", async () => {
    const inicio = new Date("2027-01-01T00:00:00Z");
    prisma.planVersion.findFirst.mockResolvedValue({
      id: "pv1",
      version: 1,
      effectiveFrom: new Date("2026-01-01"),
    });

    const r = await novaVersao("flex", { ...FLEX, mensalidadeCents: 16_990 }, {
      aPartirDe: inicio,
    });

    expect(r.ok).toBe(true);
    // Sem lacuna: uma brecha entre as duas faz contrato novo nascer sem versão
    // e cair no catálogo TypeScript, onde Flex não existe.
    expect(prisma.planVersion.update).toHaveBeenCalledWith({
      where: { id: "pv1" },
      data: { effectiveTo: inicio },
    });
    expect(prisma.planVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          version: 2,
          effectiveFrom: inicio,
          effectiveTo: null,
          mensalidadeCents: 16_990,
        }),
      }),
    );
  });

  it("primeira versão de um plano é a 1 e não encerra nada", async () => {
    prisma.planVersion.findFirst.mockResolvedValue(null);
    prisma.planVersion.create.mockResolvedValue({ id: "pv1", version: 1 });
    const r = await novaVersao("flex", FLEX);
    expect(r.ok).toBe(true);
    expect(prisma.planVersion.update).not.toHaveBeenCalled();
    expect(prisma.planVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ version: 1 }) }),
    );
  });

  it("recusa início anterior ao da versão atual", async () => {
    prisma.planVersion.findFirst.mockResolvedValue({
      id: "pv1",
      version: 1,
      effectiveFrom: new Date("2026-06-01"),
    });
    const r = await novaVersao("flex", FLEX, {
      aPartirDe: new Date("2026-03-01"),
    });
    expect(r).toEqual({
      ok: false,
      error: expect.stringMatching(/tem de\s+começar depois/),
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("recusa excedente deficitário antes de escrever", async () => {
    prisma.planVersion.findFirst.mockResolvedValue(null);
    const r = await novaVersao("flex", { ...FLEX, fiscalOverageCents: 5 });
    expect(r.ok).toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("recusa plano inexistente", async () => {
    prisma.plan.findUnique.mockResolvedValue(null);
    const r = await novaVersao("fantasma", FLEX);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/não existe/) });
  });

  it("colisão de versão concorrente vira mensagem, não exceção", async () => {
    prisma.planVersion.findFirst.mockResolvedValue(null);
    prisma.$transaction.mockRejectedValue(
      Object.assign(new Error("unique"), { code: "P2002" }),
    );
    const r = await novaVersao("flex", FLEX);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/Recarregue/) });
  });

  it("devolve os avisos da configuração junto do sucesso", async () => {
    prisma.planVersion.findFirst.mockResolvedValue(null);
    const r = await novaVersao("flex", { ...FLEX, seats: 0 });
    expect(r.ok && r.avisos.join(" ")).toMatch(/ILIMITADO/);
  });
});

describe("editarVersao", () => {
  it("reconfere a vigência no banco, não confia na tela", async () => {
    // A versão entrou em vigor entre abrir o formulário e enviar.
    prisma.planVersion.findUnique.mockResolvedValue({
      id: "pv1",
      effectiveFrom: new Date("2020-01-01"),
      effectiveTo: null,
      _count: { subscriptions: 0 },
    });
    const r = await editarVersao("pv1", FLEX);
    expect(r).toEqual({
      ok: false,
      error: expect.stringMatching(/Crie uma versão nova/),
    });
    expect(prisma.planVersion.update).not.toHaveBeenCalled();
  });

  it("salva um rascunho sem contrato", async () => {
    const futuro = new Date(Date.now() + 86_400_000 * 30);
    prisma.planVersion.findUnique.mockResolvedValue({
      id: "pv9",
      effectiveFrom: futuro,
      effectiveTo: null,
      _count: { subscriptions: 0 },
    });
    const r = await editarVersao("pv9", { ...FLEX, mensalidadeCents: 15_990 });
    expect(r.ok).toBe(true);
    expect(prisma.planVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "pv9" } }),
    );
  });

  it("recusa dados inválidos antes de tocar o banco", async () => {
    const r = await editarVersao("pv9", { ...FLEX, estrategia: "FIXED" });
    expect(r.ok).toBe(false);
    expect(prisma.planVersion.findUnique).not.toHaveBeenCalled();
  });

  it("versão inexistente devolve erro", async () => {
    prisma.planVersion.findUnique.mockResolvedValue(null);
    const r = await editarVersao("sumiu", FLEX);
    expect(r).toEqual({ ok: false, error: "Versão não encontrada." });
  });
});

describe("alterarStatusDoPlano", () => {
  it("recusa publicar plano sem versão vigente — contrato nasceria sem preço", async () => {
    prisma.plan.findUnique.mockResolvedValue({ id: "scale" });
    prisma.subscription.count.mockResolvedValue(0);
    prisma.planVersion.findFirst.mockResolvedValue(null);
    const r = await alterarStatusDoPlano("scale", "active");
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/sem preço/) });
    expect(prisma.plan.update).not.toHaveBeenCalled();
  });

  it("publica quando há versão vigente", async () => {
    prisma.plan.findUnique.mockResolvedValue({ id: "scale" });
    prisma.subscription.count.mockResolvedValue(0);
    prisma.planVersion.findFirst.mockResolvedValue({ id: "pv1" });
    const r = await alterarStatusDoPlano("scale", "active");
    expect(r.ok).toBe(true);
    expect(prisma.plan.update).toHaveBeenCalledWith({
      where: { id: "scale" },
      data: { status: "active" },
    });
  });

  it("legacy não exige versão vigente: mantém contrato e sai da vitrine", async () => {
    prisma.plan.findUnique.mockResolvedValue({ id: "business" });
    prisma.subscription.count.mockResolvedValue(12);
    const r = await alterarStatusDoPlano("business", "legacy");
    expect(r.ok).toBe(true);
    expect(prisma.planVersion.findFirst).not.toHaveBeenCalled();
  });

  it("avisa quando esconde um plano que ainda tem assinantes", async () => {
    prisma.plan.findUnique.mockResolvedValue({ id: "business" });
    prisma.subscription.count.mockResolvedValue(12);
    const r = await alterarStatusDoPlano("business", "draft");
    expect(r.ok && r.avisos.join(" ")).toMatch(/12 assinatura/);
  });

  it("recusa status fora do vocabulário", async () => {
    const r = await alterarStatusDoPlano("flex", "excluido");
    expect(r).toEqual({ ok: false, error: "Status inválido." });
    expect(prisma.plan.findUnique).not.toHaveBeenCalled();
  });
});

describe("listarPlanosAdmin", () => {
  it("conta contratos por versão numa consulta, não uma por versão", async () => {
    prisma.plan.findMany.mockResolvedValue([
      {
        id: "flex",
        name: "Flex",
        description: "",
        rank: 1,
        featured: false,
        contactSales: false,
        status: "active",
        versions: [
          {
            id: "pv2",
            planId: "flex",
            version: 2,
            effectiveFrom: new Date("2026-06-01"),
            effectiveTo: null,
            estrategia: "HYBRID",
            mensalidadeCents: 14_990,
            percentualBps: 50,
            tetoCents: 59_990,
            seats: 3,
            extraSeatCents: 3_990,
            aiCredits: 150,
            fiscalDocs: 200,
            fiscalOverageCents: 25,
            adds: [],
            highlights: [],
            notes: "",
          },
        ],
      },
    ]);
    // Duas agregações: por versão e por SLUG. A relação Plan.subscriptions
    // passa por planRefId, que nada preenche — contar por ela mostrava
    // "0 assinatura(s)" em todos os planos.
    prisma.subscription.groupBy
      .mockResolvedValueOnce([
        { planVersionId: "pv2", _count: { _all: 7 } },
        { planVersionId: null, _count: { _all: 40 } },
      ])
      .mockResolvedValueOnce([{ plan: "flex", _count: { _all: 9 } }]);

    const planos = await listarPlanosAdmin();
    expect(prisma.subscription.groupBy).toHaveBeenCalledTimes(2);
    expect(planos[0].contratos).toBe(9);
    expect(planos[0].versoes[0].contratos).toBe(7);
    expect(planos[0].versoes[0].dados.estrategia).toBe("HYBRID");
  });

  it("estratégia corrompida no banco cai em FIXED em vez de quebrar a tela", async () => {
    prisma.plan.findMany.mockResolvedValue([
      {
        id: "x",
        name: "X",
        description: "",
        rank: 0,
        featured: false,
        contactSales: false,
        status: "draft",
        versions: [
          {
            id: "pv1",
            planId: "x",
            version: 1,
            effectiveFrom: new Date(),
            effectiveTo: null,
            estrategia: "SEI_LA",
            mensalidadeCents: 0,
            percentualBps: 0,
            tetoCents: 0,
            seats: 1,
            extraSeatCents: null,
            aiCredits: 0,
            fiscalDocs: 0,
            fiscalOverageCents: 25,
            adds: [],
            highlights: [],
            notes: "",
          },
        ],
      },
    ]);
    prisma.subscription.groupBy.mockResolvedValue([]);
    const planos = await listarPlanosAdmin();
    expect(planos[0].versoes[0].dados.estrategia).toBe("FIXED");
    expect(planos[0].contratos).toBe(0);
  });
});
