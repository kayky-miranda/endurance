import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Fechamento de ciclo.
 *
 * Critérios de aceite do escopo, nesta ordem:
 *  1. fechar o mesmo ciclo duas vezes não gera duas faturas;
 *  2. a soma das linhas é igual ao total;
 *  3. crédito a favor do cliente é transportado, nunca descartado;
 *  4. o contador de franquia zera na virada.
 */

const { prisma, condicoesDaAssinatura, vendasElegiveis } = vi.hoisted(() => ({
  prisma: {
    subscription: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    invoice: { findFirst: vi.fn(), create: vi.fn(), count: vi.fn() },
    user: { count: vi.fn() },
    $transaction: vi.fn(),
  },
  condicoesDaAssinatura: vi.fn(),
  vendasElegiveis: vi.fn(),
}));

// Com o RLS desligado, db.ts define `prismaAdmin` como o próprio `prisma` e
// `orgTx` como um `$transaction` comum — o mock reproduz isso.
vi.mock("@/lib/db", () => ({
  prisma,
  prismaAdmin: prisma,
  orgTx: (_org: string, fn: (tx: unknown) => unknown) => prisma.$transaction(fn),
}));
vi.mock("@/lib/db-rls", () => ({
  comEscopo: vi.fn(async (_org: string, fn: () => unknown) => fn()),
}));
vi.mock("@/lib/endurance/plan-store", () => ({ condicoesDaAssinatura }));
vi.mock("@/lib/endurance/usage-metering", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, vendasElegiveis };
});

import {
  chaveDoCiclo,
  fecharCiclo,
  fecharCiclosVencidos,
  montarLinhas,
  somaDasLinhas,
} from "@/lib/endurance/cycle-close";

const INICIO = new Date("2026-11-01T00:00:00Z");
const FIM = new Date("2026-12-01T00:00:00Z");
const DEPOIS = new Date("2026-12-02T00:00:00Z");

const TERMOS_FLEX = {
  planId: "flex",
  planName: "Flex",
  planVersionId: "pv_flex_1",
  versao: 1,
  origem: "banco" as const,
  condicoes: {
    estrategia: "HYBRID" as const,
    mensalidadeCents: 14_990,
    percentualBps: 50,
    tetoCents: 59_990,
  },
  entitlements: {
    seats: 3,
    extraSeatCents: 3_990,
    aiCredits: 150,
    fiscalDocs: 200,
    fiscalOverageCents: 25,
    adds: [],
  },
};

function assinatura(over: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    organizationId: "org_1",
    plan: "flex",
    planVersionId: "pv_flex_1",
    status: "active",
    currentPeriodStart: INICIO,
    currentPeriodEnd: FIM,
    fiscalDocsUsed: 0,
    aiCreditsUsed: 0,
    creditoCents: 0,
    ...over,
  };
}

function medicao(bruto: number, cancelado = 0) {
  return {
    inicio: INICIO,
    fim: FIM,
    brutoCents: bruto,
    canceladoCents: cancelado,
    liquidoCents: bruto - cancelado,
    vendas: 1,
    cancelamentos: cancelado ? 1 : 0,
    limitacoes: [],
  };
}

/** Deixa o `$transaction` rodar o callback com um `tx` que grava em memória. */
function transacaoAoVivo() {
  const gravado: { invoice?: Record<string, unknown>; sub?: Record<string, unknown> } = {};
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({
      invoice: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          gravado.invoice = data;
          return { id: "inv_1", number: data.number, ...data };
        }),
      },
      subscription: {
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          gravado.sub = data;
          return data;
        }),
      },
    }),
  );
  return gravado;
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.invoice.findFirst.mockResolvedValue(null);
  prisma.invoice.count.mockResolvedValue(0);
  prisma.user.count.mockResolvedValue(1);
  condicoesDaAssinatura.mockResolvedValue(TERMOS_FLEX);
  vendasElegiveis.mockResolvedValue(medicao(0));
});

describe("linhas e total", () => {
  it("a soma das linhas é o total — caso 4 do escopo", () => {
    const { linhas, totalCents } = montarLinhas({
      termos: TERMOS_FLEX,
      vendasElegiveisCents: 10_000_000,
      franquias: [
        {
          recurso: "Documentos fiscais",
          incluido: 200,
          consumido: 250,
          precoUnitarioCents: 25,
        },
      ],
      adicionais: [],
      creditoAplicadoCents: 0,
    });
    expect(totalCents).toBe(61_240);
    expect(somaDasLinhas(linhas)).toBe(totalCents);
  });

  it("o teto aparece como linha, não some dentro da assinatura", () => {
    const { linhas } = montarLinhas({
      termos: TERMOS_FLEX,
      vendasElegiveisCents: 10_000_000,
      franquias: [],
      adicionais: [],
      creditoAplicadoCents: 0,
    });
    const teto = linhas.find((l) => l.descricao.includes("Teto"));
    // R$ 649,90 de subtotal cortado em R$ 599,90 = −R$ 50,00.
    expect(teto?.totalCents).toBe(-5_000);
  });

  it("o percentual sai em linha própria, com a base escrita", () => {
    const { linhas } = montarLinhas({
      termos: TERMOS_FLEX,
      vendasElegiveisCents: 2_000_000,
      franquias: [],
      adicionais: [],
      creditoAplicadoCents: 0,
    });
    const variavel = linhas.find((l) => l.descricao.includes("0,5%"));
    expect(variavel?.totalCents).toBe(10_000);
    expect(variavel?.descricao).toContain("20.000,00");
  });

  it("a parte variável tem kind próprio, somável sem ler descrição", () => {
    // Enquanto B9 estiver aberto, esta linha é faturada e NÃO cobrada pelo
    // gateway. O painel soma exatamente este kind para dizer quanto ficou a
    // receber; se ela voltasse a ser "assinatura", o número viraria zero em
    // silêncio e a receita sumiria do radar.
    const { linhas } = montarLinhas({
      termos: TERMOS_FLEX,
      vendasElegiveisCents: 2_000_000,
      franquias: [],
      adicionais: [],
      creditoAplicadoCents: 0,
    });
    const porKind = linhas.map((l) => l.kind);
    expect(porKind).toContain("participacao");
    expect(
      linhas.filter((l) => l.kind === "participacao").length,
    ).toBe(1);
    expect(
      linhas.find((l) => l.kind === "participacao")?.totalCents,
    ).toBe(10_000);
    // A mensalidade continua sendo "assinatura": separar as duas é o ponto.
    expect(
      linhas.find((l) => l.kind === "assinatura")?.totalCents,
    ).toBe(14_990);
  });

  it("plano fixo não produz linha de participação", () => {
    const { linhas } = montarLinhas({
      termos: {
        ...TERMOS_FLEX,
        condicoes: {
          ...TERMOS_FLEX.condicoes,
          estrategia: "FIXED" as const,
          percentualBps: 0,
        },
      },
      vendasElegiveisCents: 50_000_000,
      franquias: [],
      adicionais: [],
      creditoAplicadoCents: 0,
    });
    expect(linhas.some((l) => l.kind === "participacao")).toBe(false);
  });

  it("plano fixo não gera linha de percentual", () => {
    const { linhas, totalCents } = montarLinhas({
      termos: {
        ...TERMOS_FLEX,
        planId: "growth",
        planName: "Growth",
        condicoes: {
          estrategia: "FIXED",
          mensalidadeCents: 39_990,
          percentualBps: 0,
          tetoCents: 0,
        },
      },
      vendasElegiveisCents: 50_000_000,
      franquias: [],
      adicionais: [],
      creditoAplicadoCents: 0,
    });
    expect(linhas).toHaveLength(1);
    expect(totalCents).toBe(39_990);
    expect(somaDasLinhas(linhas)).toBe(totalCents);
  });

  it("desconto entra negativo e a soma continua fechando", () => {
    const { linhas, totalCents } = montarLinhas({
      termos: TERMOS_FLEX,
      vendasElegiveisCents: 0,
      franquias: [],
      adicionais: [],
      creditoAplicadoCents: 5_000,
    });
    expect(totalCents).toBe(9_990);
    expect(somaDasLinhas(linhas)).toBe(totalCents);
    expect(linhas.find((l) => l.kind === "desconto")?.totalCents).toBe(-5_000);
  });
});

describe("idempotência", () => {
  it("fatura já existente é devolvida sem recalcular nada", async () => {
    prisma.invoice.findFirst.mockResolvedValue({
      id: "inv_ja",
      number: "2026-0007",
      totalCents: 24_990,
      periodStart: INICIO,
      periodEnd: FIM,
      creditoAplicadoCents: 0,
      creditoGeradoCents: 0,
      lines: [],
    });
    prisma.subscription.findUnique.mockResolvedValue(assinatura());

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok && r.jaExistia).toBe(true);
    expect(r.ok && r.fatura.id).toBe("inv_ja");
    // Não mediu, não calculou, não girou o período.
    expect(vendasElegiveis).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("colisão de cycleKey devolve a fatura do outro processo", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    prisma.$transaction.mockRejectedValue(
      Object.assign(new Error("unique"), {
        code: "P2002",
        meta: { target: ["organizationId", "cycleKey"] },
      }),
    );
    // Na primeira busca não existia; na segunda, o outro processo já gravou.
    prisma.invoice.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "inv_concorrente",
        number: "2026-0008",
        totalCents: 14_990,
        periodStart: INICIO,
        periodEnd: FIM,
        creditoAplicadoCents: 0,
        creditoGeradoCents: 0,
        lines: [],
      });

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok && r.jaExistia).toBe(true);
    expect(r.ok && r.fatura.id).toBe("inv_concorrente");
  });

  it("forçar duas vezes NÃO cobra dois ciclos", async () => {
    // Era o bug: com `forcar` booleano, a primeira chamada fechava e girava o
    // período, e a segunda encontrava um ciclo novo e fechava esse também.
    // Medido contra o staging. Agora o `forcar` nomeia o ciclo, então na
    // segunda chamada a chave não corresponde mais.
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ currentPeriodStart: FIM, currentPeriodEnd: new Date("2026-12-31") }),
    );
    const r = await fecharCiclo("org_1", { em: DEPOIS, forcar: "2026-11-01" });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.motivo).toContain("2026-12-01");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("forçar com a chave certa fecha", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    transacaoAoVivo();
    const r = await fecharCiclo("org_1", {
      em: new Date("2026-11-15"),
      forcar: "2026-11-01",
    });
    expect(r.ok).toBe(true);
  });

  it("recupera atraso UM ciclo por execução, sem repetir chave", async () => {
    // Assinatura vencida há meses: o cron fecha o ciclo seguinte a cada
    // execução até alcançar o presente. Ciclo consumido e não faturado é ciclo
    // devido; emitir todos de uma vez entregaria um punhado de faturas no
    // mesmo minuto.
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    const g = transacaoAoVivo();

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok && r.fatura.cycleKey).toBe("2026-11-01");
    // Girou para o ciclo seguinte; a próxima execução fecha ESSE, com chave
    // diferente, e o índice único cuida do resto.
    expect(g.sub?.currentPeriodStart).toBe(FIM);
  });

  it("a chave do ciclo é a data de início, estável", () => {
    expect(chaveDoCiclo(new Date("2026-11-01T13:45:22.123Z"))).toBe("2026-11-01");
  });
});

describe("guardas", () => {
  it("não fecha ciclo em andamento", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    const r = await fecharCiclo("org_1", { em: new Date("2026-11-15") });
    expect(r.ok).toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("mas fecha quando forçado — é o caminho do teste e do suporte", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    transacaoAoVivo();
    const r = await fecharCiclo("org_1", {
      em: new Date("2026-11-15"),
      forcar: "2026-11-01",
    });
    expect(r.ok).toBe(true);
  });

  it("assinatura em teste não gera fatura", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ status: "trialing" }),
    );
    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.motivo).toContain("trialing");
  });

  it("assinatura cancelada não gera fatura", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ status: "canceled" }),
    );
    expect((await fecharCiclo("org_1", { em: DEPOIS })).ok).toBe(false);
  });

  it("past_due GERA fatura — inadimplente continua consumindo", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ status: "past_due" }),
    );
    transacaoAoVivo();
    expect((await fecharCiclo("org_1", { em: DEPOIS })).ok).toBe(true);
  });

  it("plano que não existe recusa em vez de cobrar zero", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    condicoesDaAssinatura.mockResolvedValue(null);
    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.motivo).toContain("não encontrado");
  });
});

describe("crédito do cliente", () => {
  it("abate a fatura e o resto continua como saldo", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ creditoCents: 20_000 }),
    );
    const g = transacaoAoVivo();

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    // Fatura seria R$ 149,90; crédito de R$ 200,00 cobre tudo.
    expect(r.ok && r.fatura.totalCents).toBe(0);
    expect(r.ok && r.fatura.creditoAplicadoCents).toBe(14_990);
    // Sobram R$ 50,10 de saldo.
    expect(g.sub?.creditoCents).toBe(5_010);
  });

  it("com gateway, o crédito NÃO abate a mensalidade que a assinatura recorrente cobra", async () => {
    // Só mensalidade, sem vendas. A assinatura recorrente vai cobrar R$ 149,90
    // de qualquer jeito: uma fatura dizendo R$ 0,00 seria mentira.
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ creditoCents: 20_000, asaasSubscriptionId: "sub_asaas_1" }),
    );
    const g = transacaoAoVivo();
    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok && r.fatura.creditoAplicadoCents).toBe(0);
    expect(r.ok && r.fatura.totalCents).toBe(14_990);
    // O crédito não some: espera inteiro para um ciclo com parte avulsa.
    expect(g.sub?.creditoCents).toBe(20_000);
  });

  it("com gateway, o crédito abate a parte avulsa (participação) e o resto fica de saldo", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ creditoCents: 20_000, asaasSubscriptionId: "sub_asaas_1" }),
    );
    // R$ 10.000 de vendas → participação de R$ 50,00.
    vendasElegiveis.mockResolvedValue(medicao(1_000_000));
    const g = transacaoAoVivo();
    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok && r.fatura.creditoAplicadoCents).toBe(5_000);
    // Sobra só a mensalidade, que a assinatura recorrente cobra.
    expect(r.ok && r.fatura.totalCents).toBe(14_990);
    expect(g.sub?.creditoCents).toBe(15_000);
  });

  it("nunca aplica mais crédito do que a fatura", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ creditoCents: 999_999 }),
    );
    const g = transacaoAoVivo();
    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok && r.fatura.creditoAplicadoCents).toBe(14_990);
    expect(g.sub?.creditoCents).toBe(999_999 - 14_990);
  });

  it("cancelamento acima das vendas gera crédito do PERCENTUAL do excesso", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    // R$ 50 de venda, R$ 2.050 cancelados → excesso de R$ 2.000.
    vendasElegiveis.mockResolvedValue(medicao(5_000, 205_000));
    const g = transacaoAoVivo();

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    // 0,5% de R$ 2.000 = R$ 10,00. Não o excesso inteiro: aquilo é
    // faturamento do cliente, não receita nossa.
    expect(r.ok && r.fatura.creditoGeradoCents).toBe(1_000);
    expect(g.sub?.creditoCents).toBe(1_000);
  });

  it("plano fixo não gera crédito de percentual — não cobrou percentual", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    condicoesDaAssinatura.mockResolvedValue({
      ...TERMOS_FLEX,
      condicoes: {
        estrategia: "FIXED",
        mensalidadeCents: 39_990,
        percentualBps: 0,
        tetoCents: 0,
      },
    });
    vendasElegiveis.mockResolvedValue(medicao(0, 500_000));
    const g = transacaoAoVivo();

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok && r.fatura.creditoGeradoCents).toBe(0);
    expect(g.sub?.creditoCents).toBe(0);
  });
});

describe("virada do ciclo", () => {
  it("gira o período e zera os contadores de franquia", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ fiscalDocsUsed: 247, aiCreditsUsed: 93 }),
    );
    const g = transacaoAoVivo();

    await fecharCiclo("org_1", { em: DEPOIS });
    expect(g.sub?.currentPeriodStart).toBe(FIM);
    expect(g.sub?.fiscalDocsUsed).toBe(0);
    expect(g.sub?.aiCreditsUsed).toBe(0);
    expect(g.sub?.fiscalDocsSince).toBe(FIM);
  });

  it("o excedente do ciclo que fechou é cobrado nele, não no seguinte", async () => {
    prisma.subscription.findUnique.mockResolvedValue(
      assinatura({ fiscalDocsUsed: 250 }),
    );
    const g = transacaoAoVivo();

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    const exc = r.ok && r.fatura.linhas.find((l) => l.kind === "excedente");
    expect(exc && exc.quantidade).toBe(50);
    expect(exc && exc.totalCents).toBe(1_250);
    expect(g.sub?.fiscalDocsUsed).toBe(0);
  });

  it("a fatura grava a versão de plano que a precificou", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    const g = transacaoAoVivo();
    await fecharCiclo("org_1", { em: DEPOIS });
    expect(g.invoice?.planVersionId).toBe("pv_flex_1");
    expect(g.invoice?.cycleKey).toBe("2026-11-01");
    expect(g.invoice?.status).toBe("pendente");
  });

  it("amount em Decimal fica em sincronia com totalCents", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    vendasElegiveis.mockResolvedValue(medicao(2_000_000));
    const g = transacaoAoVivo();
    await fecharCiclo("org_1", { em: DEPOIS });
    expect(g.invoice?.totalCents).toBe(24_990);
    expect(g.invoice?.amount).toBe("249.90");
  });
});

describe("usuário adicional", () => {
  it("cobra só o que passa do plano", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    prisma.user.count.mockResolvedValue(5); // plano dá 3
    transacaoAoVivo();

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    const add = r.ok && r.fatura.linhas.find((l) => l.kind === "adicional");
    expect(add && add.totalCents).toBe(7_980); // 2 × R$ 39,90
  });

  it("não cobra quando o plano não vende assento avulso", async () => {
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    prisma.user.count.mockResolvedValue(30);
    condicoesDaAssinatura.mockResolvedValue({
      ...TERMOS_FLEX,
      entitlements: { ...TERMOS_FLEX.entitlements, extraSeatCents: null },
    });
    transacaoAoVivo();

    const r = await fecharCiclo("org_1", { em: DEPOIS });
    expect(r.ok && r.fatura.linhas.some((l) => l.kind === "adicional")).toBe(
      false,
    );
    expect(prisma.user.count).not.toHaveBeenCalled();
  });
});

describe("laço do cron", () => {
  it("uma organização ruim não derruba as outras", async () => {
    prisma.subscription.findMany.mockResolvedValue([
      { organizationId: "org_boa" },
      { organizationId: "org_ruim" },
      { organizationId: "org_boa2" },
    ]);
    prisma.subscription.findUnique.mockImplementation(
      async ({ where }: { where: { organizationId: string } }) => {
        if (where.organizationId === "org_ruim") throw new Error("banco caiu");
        return assinatura({ organizationId: where.organizationId });
      },
    );
    transacaoAoVivo();

    const r = await fecharCiclosVencidos(DEPOIS);
    expect(r.fechadas).toBe(2);
    expect(r.erros).toHaveLength(1);
    expect(r.erros[0].orgId).toBe("org_ruim");
  });

  it("conta separadamente o que já estava fechado", async () => {
    prisma.subscription.findMany.mockResolvedValue([
      { organizationId: "org_1" },
    ]);
    prisma.subscription.findUnique.mockResolvedValue(assinatura());
    prisma.invoice.findFirst.mockResolvedValue({
      id: "inv_ja",
      number: "2026-0001",
      totalCents: 14_990,
      periodStart: INICIO,
      periodEnd: FIM,
      creditoAplicadoCents: 0,
      creditoGeradoCents: 0,
      lines: [],
    });

    const r = await fecharCiclosVencidos(DEPOIS);
    expect(r).toMatchObject({ fechadas: 0, jaFechadas: 1 });
  });
});
