import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * Cobrança avulsa da fatura de ciclo (1.9).
 *
 * O que não pode falhar, do mais caro para o menos:
 *  1. cobrar a mesma fatura duas vezes;
 *  2. cobrar de novo a mensalidade que a assinatura recorrente já cobra;
 *  3. o pagamento da cobrança avulsa mexer na assinatura (renovar o período);
 *  4. começar a cobrar só porque o código foi publicado.
 */

const { prisma, comEscopo } = vi.hoisted(() => ({
  prisma: {
    invoice: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  comEscopo: vi.fn(async (_org: string, fn: () => unknown) => fn()),
}));

// Com RLS desligado `prismaAdmin` é o mesmo objeto que `prisma` (db.ts).
vi.mock("@/lib/db", () => ({ prisma, prismaAdmin: prisma }));
vi.mock("@/lib/db-rls", () => ({ comEscopo }));

import {
  INVOICE_REF_PREFIX,
  MIN_CHARGE_CENTS,
  invoiceExternalReference,
  invoiceIdFromReference,
  parteRecorrenteCents,
  valorAvulsoCents,
} from "@/lib/endurance/invoice-charge-ref";
import { manualProvider } from "@/lib/endurance/billing-providers/manual";
import {
  aplicarEventoDeFatura,
  cobrancaLigada,
  cobrarFatura,
  cobrarFaturasPendentes,
  JANELA_DE_COBRANCA_DIAS,
  RESERVA_EXPIRA_MS,
} from "@/lib/endurance/invoice-charge";
import type {
  BillingProvider,
  ChargeInvoiceInput,
} from "@/lib/endurance/billing-provider";

const LIGADA = { BILLING_CHARGE_INVOICES: "true" };
const AGORA = new Date("2026-12-08T12:00:00Z");

// Fatura Flex típica: R$ 149,90 de mensalidade + R$ 40,00 de participação +
// R$ 2,50 de excedente fiscal = R$ 192,40. Avulso = R$ 42,50.
const LINHAS = [
  { kind: "assinatura", totalCents: 14_990 },
  { kind: "participacao", totalCents: 4_000 },
  { kind: "excedente", totalCents: 250 },
];

function fatura(over: Record<string, unknown> = {}) {
  return {
    id: "inv_1",
    organizationId: "org_1",
    number: "2026-0007",
    cycleKey: "2026-11-01",
    status: "pendente",
    totalCents: 19_240,
    issuedAt: new Date("2026-12-02T05:00:00Z"),
    gatewayChargeId: null,
    chargeSkipReason: "",
    lines: LINHAS,
    subscription: { asaasCustomerId: "cus_1" },
    ...over,
  };
}

function gateway(
  impl?: (i: ChargeInvoiceInput) => ReturnType<BillingProvider["chargeInvoice"]>,
): BillingProvider & { chargeInvoice: ReturnType<typeof vi.fn> } {
  return {
    id: "fake",
    external: true,
    createSubscription: vi.fn(),
    cancelSubscription: vi.fn(),
    chargeInvoice: vi.fn(
      impl ?? (async () => ({ ok: true, chargeId: "pay_1", invoiceUrl: "https://pague/1" })),
    ),
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.invoice.updateMany.mockResolvedValue({ count: 1 });
  prisma.invoice.update.mockResolvedValue({});
});

describe("referência externa", () => {
  it("leva o prefixo de fatura e volta para o id", () => {
    const ref = invoiceExternalReference("inv_9");
    expect(ref).toBe(`${INVOICE_REF_PREFIX}inv_9`);
    expect(invoiceIdFromReference(ref)).toBe("inv_9");
  });

  it("referência de assinatura (orgId) NÃO é lida como fatura", () => {
    // Se fosse, o webhook trataria o pagamento da assinatura como de fatura.
    expect(invoiceIdFromReference("org_1")).toBeNull();
    expect(invoiceIdFromReference("")).toBeNull();
    expect(invoiceIdFromReference(INVOICE_REF_PREFIX)).toBeNull();
  });
});

describe("valor avulso", () => {
  it("é o total menos a mensalidade que a assinatura recorrente já cobra", () => {
    expect(parteRecorrenteCents(LINHAS)).toBe(14_990);
    expect(valorAvulsoCents(19_240, LINHAS)).toBe(4_250);
  });

  it("respeita o teto: a linha negativa já está no total", () => {
    const linhas = [
      { kind: "assinatura", totalCents: 14_990 },
      { kind: "participacao", totalCents: 100_000 },
      { kind: "ajuste", totalCents: -55_000 }, // teto de R$ 599,90
    ];
    expect(valorAvulsoCents(59_990, linhas)).toBe(45_000);
  });

  it("nunca é negativo", () => {
    expect(valorAvulsoCents(10_000, LINHAS)).toBe(0);
  });

  it("plano só de mensalidade não tem nada avulso", () => {
    expect(valorAvulsoCents(39_990, [{ kind: "assinatura", totalCents: 39_990 }])).toBe(0);
  });
});

describe("provedor manual (stub)", () => {
  const base = {
    orgId: "org_1",
    invoiceId: "inv_1",
    customerId: "c",
    description: "d",
    dueDate: AGORA,
  };

  it("é determinístico pela fatura: chamar duas vezes devolve a mesma cobrança", async () => {
    const a = await manualProvider.chargeInvoice({ ...base, valueCents: 4_250 });
    const b = await manualProvider.chargeInvoice({ ...base, valueCents: 4_250 });
    expect(a.ok).toBe(true);
    expect(a.chargeId).toBe(b.chargeId);
  });

  it("aplica o mesmo mínimo do gateway", async () => {
    const r = await manualProvider.chargeInvoice({ ...base, valueCents: MIN_CHARGE_CENTS - 1 });
    expect(r.ok).toBe(false);
    expect(r.belowMinimum).toBe(true);
  });

  it("recusa valor não inteiro ou não positivo", async () => {
    expect((await manualProvider.chargeInvoice({ ...base, valueCents: 0 })).ok).toBe(false);
    expect((await manualProvider.chargeInvoice({ ...base, valueCents: 12.5 })).ok).toBe(false);
  });
});

describe("cobrarFatura", () => {
  it("DESLIGADA por padrão: não lê nem cobra nada", async () => {
    const g = gateway();
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: {} });
    expect(r).toEqual({ status: "ignorada", motivo: "desligado" });
    expect(prisma.invoice.findUnique).not.toHaveBeenCalled();
    expect(g.chargeInvoice).not.toHaveBeenCalled();
    expect(cobrancaLigada({ BILLING_CHARGE_INVOICES: "1" })).toBe(false);
  });

  it("sem gateway real (manual) não finge ter cobrado", async () => {
    const r = await cobrarFatura("inv_1", { provider: manualProvider, agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "sem_gateway" });
  });

  it("cobra SÓ a parte avulsa, com referência da fatura e vencimento futuro", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura());
    const g = gateway();
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: LIGADA });

    expect(r).toEqual({ status: "cobrada", chargeId: "pay_1", valorCents: 4_250, jaExistia: false });
    const enviado = g.chargeInvoice.mock.calls[0][0] as ChargeInvoiceInput;
    expect(enviado.valueCents).toBe(4_250); // e não 19_240
    expect(enviado.invoiceId).toBe("inv_1");
    expect(enviado.customerId).toBe("cus_1");
    expect(enviado.dueDate.getTime()).toBeGreaterThan(AGORA.getTime());
    // Grava o id, o link e o valor exato enviado.
    expect(prisma.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          gatewayChargeId: "pay_1",
          gatewayChargeUrl: "https://pague/1",
          chargedCents: 4_250,
        }),
      }),
    );
  });

  it("roda dentro do escopo da empresa dona da fatura (RLS)", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura());
    await cobrarFatura("inv_1", { provider: gateway(), agora: AGORA, env: LIGADA });
    expect(comEscopo).toHaveBeenCalledWith("org_1", expect.any(Function));
  });

  it("fatura já cobrada não é cobrada de novo", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura({ gatewayChargeId: "pay_0" }));
    const g = gateway();
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "ja_cobrada" });
    expect(g.chargeInvoice).not.toHaveBeenCalled();
  });

  it("reserva concorrente: só uma execução chama o gateway", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura());
    // A segunda execução encontra a reserva da primeira.
    prisma.invoice.updateMany.mockResolvedValueOnce({ count: 0 });
    const g = gateway();
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "em_andamento" });
    expect(g.chargeInvoice).not.toHaveBeenCalled();
  });

  it("a reserva é condicional e aceita reaproveitar uma reserva vencida", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura());
    await cobrarFatura("inv_1", { provider: gateway(), agora: AGORA, env: LIGADA });
    const where = prisma.invoice.updateMany.mock.calls[0][0].where;
    expect(where.gatewayChargeId).toBeNull();
    expect(where.OR).toEqual([
      { chargeClaimedAt: null },
      { chargeClaimedAt: { lt: new Date(AGORA.getTime() - RESERVA_EXPIRA_MS) } },
    ]);
  });

  it("falha no gateway solta a reserva para tentar de novo", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura());
    const g = gateway(async () => ({ ok: false, error: "asaas_503" }));
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "falhou", erro: "asaas_503" });
    expect(prisma.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { chargeClaimedAt: null } }),
    );
  });

  it("abaixo do mínimo: não chama o gateway e registra o motivo", async () => {
    // Avulso de R$ 3,00.
    prisma.invoice.findUnique.mockResolvedValue(
      fatura({
        totalCents: 15_290,
        lines: [
          { kind: "assinatura", totalCents: 14_990 },
          { kind: "participacao", totalCents: 300 },
        ],
      }),
    );
    const g = gateway();
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "abaixo_do_minimo" });
    expect(g.chargeInvoice).not.toHaveBeenCalled();
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { chargeSkipReason: "abaixo_do_minimo" } }),
    );
  });

  it("fatura só de mensalidade: coberta pela assinatura, nada a cobrar", async () => {
    prisma.invoice.findUnique.mockResolvedValue(
      fatura({ totalCents: 39_990, lines: [{ kind: "assinatura", totalCents: 39_990 }] }),
    );
    const g = gateway();
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "coberta_pela_assinatura" });
    expect(g.chargeInvoice).not.toHaveBeenCalled();
  });

  it("sem cliente no gateway: registra e não cobra", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura({ subscription: { asaasCustomerId: null } }));
    const g = gateway();
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "sem_cliente_no_gateway" });
    expect(g.chargeInvoice).not.toHaveBeenCalled();
  });

  it("fatura fora da janela não é cobrada sozinha", async () => {
    const velha = new Date(AGORA.getTime() - (JANELA_DE_COBRANCA_DIAS + 1) * 864e5);
    prisma.invoice.findUnique.mockResolvedValue(fatura({ issuedAt: velha }));
    const g = gateway();
    const r = await cobrarFatura("inv_1", { provider: g, agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "fora_da_janela" });
    expect(g.chargeInvoice).not.toHaveBeenCalled();
  });

  it("fatura que não é de ciclo (troca de plano) não é cobrada aqui", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura({ cycleKey: null }));
    const r = await cobrarFatura("inv_1", { provider: gateway(), agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "nao_e_de_ciclo" });
  });

  it("fatura já paga não é cobrada", async () => {
    prisma.invoice.findUnique.mockResolvedValue(fatura({ status: "paga" }));
    const r = await cobrarFatura("inv_1", { provider: gateway(), agora: AGORA, env: LIGADA });
    expect(r).toEqual({ status: "ignorada", motivo: "nao_pendente" });
  });
});

describe("cobrarFaturasPendentes", () => {
  it("desligada: não consulta o banco", async () => {
    const r = await cobrarFaturasPendentes({ provider: gateway(), agora: AGORA, env: {} });
    expect(r.desligado).toBe(true);
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
  });

  it("uma fatura que falha não impede as outras", async () => {
    prisma.invoice.findMany.mockResolvedValue([{ id: "inv_a" }, { id: "inv_b" }]);
    prisma.invoice.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      fatura({ id: where.id }),
    );
    let n = 0;
    const g = gateway(async () =>
      ++n === 1 ? { ok: false, error: "asaas_500" } : { ok: true, chargeId: "pay_b" },
    );
    const r = await cobrarFaturasPendentes({ provider: g, agora: AGORA, env: LIGADA });
    expect(r.cobradas).toBe(1);
    expect(r.erros).toEqual([{ invoiceId: "inv_a", erro: "asaas_500" }]);
  });

  it("só busca faturas de ciclo, pendentes, sem cobrança e dentro da janela", async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    await cobrarFaturasPendentes({ provider: gateway(), agora: AGORA, env: LIGADA });
    const where = prisma.invoice.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      cycleKey: { not: null },
      status: "pendente",
      gatewayChargeId: null,
    });
    expect(where.issuedAt.gte.getTime()).toBe(AGORA.getTime() - JANELA_DE_COBRANCA_DIAS * 864e5);
  });
});

describe("aplicarEventoDeFatura (webhook)", () => {
  it("pagamento confirmado marca a fatura como paga, dentro do escopo", async () => {
    prisma.invoice.findUnique.mockResolvedValue({ id: "inv_1", organizationId: "org_1" });
    const r = await aplicarEventoDeFatura("inv_1", "PAYMENT_RECEIVED", AGORA);
    expect(r).toEqual({ invoiceId: "inv_1", mudou: true, orgId: "org_1" });
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv_1", organizationId: "org_1", status: { not: "paga" } },
      data: { status: "paga", paidAt: AGORA },
    });
    expect(comEscopo).toHaveBeenCalledWith("org_1", expect.any(Function));
  });

  it("reentrega do mesmo evento não muda nada", async () => {
    prisma.invoice.findUnique.mockResolvedValue({ id: "inv_1", organizationId: "org_1" });
    prisma.invoice.updateMany.mockResolvedValueOnce({ count: 0 });
    const r = await aplicarEventoDeFatura("inv_1", "PAYMENT_CONFIRMED", AGORA);
    expect(r.mudou).toBe(false);
  });

  it("atraso da cobrança avulsa NÃO toca em nada (regra pendente C4)", async () => {
    prisma.invoice.findUnique.mockResolvedValue({ id: "inv_1", organizationId: "org_1" });
    const r = await aplicarEventoDeFatura("inv_1", "PAYMENT_OVERDUE", AGORA);
    expect(r.mudou).toBe(false);
    expect(prisma.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("fatura inexistente é ignorada sem erro", async () => {
    prisma.invoice.findUnique.mockResolvedValue(null);
    const r = await aplicarEventoDeFatura("inv_x", "PAYMENT_RECEIVED", AGORA);
    expect(r).toEqual({ invoiceId: "inv_x", mudou: false, orgId: null });
  });
});

describe("adaptador Asaas — chargeInvoice", () => {
  const fetchMock = vi.fn();

  async function carregar() {
    vi.resetModules();
    vi.stubEnv("ASAAS_API_KEY", "$aact_hmlg_teste");
    vi.stubEnv("ASAAS_ENV", "sandbox");
    vi.stubGlobal("fetch", fetchMock);
    return (await import("@/lib/endurance/billing-providers/asaas")).asaasProvider;
  }

  const resp = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  const entrada = {
    orgId: "org_1",
    invoiceId: "inv_1",
    customerId: "cus_1",
    valueCents: 4_250,
    description: "fatura",
    dueDate: new Date("2026-12-13T12:00:00Z"),
  };

  beforeEach(() => fetchMock.mockReset());
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("cobrança já existente no gateway é devolvida, não criada de novo", async () => {
    const p = await carregar();
    fetchMock.mockResolvedValueOnce(
      resp(200, { data: [{ id: "pay_9", status: "PENDING", invoiceUrl: "u", deleted: false }] }),
    );
    const r = await p.chargeInvoice(entrada);
    expect(r).toEqual({ ok: true, chargeId: "pay_9", invoiceUrl: "u", alreadyExisted: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      `externalReference=${encodeURIComponent("invoice:inv_1")}`,
    );
  });

  it("cria com o valor em reais, o cliente escolhendo a forma, e a referência da fatura", async () => {
    const p = await carregar();
    fetchMock
      .mockResolvedValueOnce(resp(200, { data: [] }))
      .mockResolvedValueOnce(resp(200, { id: "pay_1", invoiceUrl: "https://pague" }));
    const r = await p.chargeInvoice(entrada);
    expect(r).toEqual({ ok: true, chargeId: "pay_1", invoiceUrl: "https://pague" });
    const [url, init] = fetchMock.mock.calls[1];
    expect(String(url)).toBe("https://api-sandbox.asaas.com/v3/payments");
    expect(JSON.parse(init.body)).toEqual({
      customer: "cus_1",
      billingType: "UNDEFINED",
      value: 42.5,
      dueDate: "2026-12-13",
      description: "fatura",
      externalReference: "invoice:inv_1",
    });
  });

  it("se não conseguir conferir a existência, NÃO cria às cegas", async () => {
    const p = await carregar();
    fetchMock.mockResolvedValueOnce(resp(503, {}));
    const r = await p.chargeInvoice(entrada);
    expect(r.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("abaixo do mínimo nem chama o gateway", async () => {
    const p = await carregar();
    const r = await p.chargeInvoice({ ...entrada, valueCents: 499 });
    expect(r.belowMinimum).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("recusa de valor mínimo vinda do Asaas vira belowMinimum", async () => {
    const p = await carregar();
    fetchMock
      .mockResolvedValueOnce(resp(200, { data: [] }))
      .mockResolvedValueOnce(
        resp(400, {
          errors: [
            {
              code: "invalid_value",
              description:
                "O valor mínimo para cobranças com a forma de pagamento Pergunte ao Cliente é R$ 5,00.",
            },
          ],
        }),
      );
    const r = await p.chargeInvoice({ ...entrada, valueCents: 600 });
    expect(r.ok).toBe(false);
    expect(r.belowMinimum).toBe(true);
  });
});
