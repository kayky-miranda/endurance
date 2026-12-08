import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Webhooks sem sessão sob RLS: PIX (Mercado Pago) e WhatsApp (Meta).
 *
 * Os dois chegam sem empresa no contexto. Com DB_RLS=on, o client do app sem
 * escopo enxerga ZERO linhas — a cobrança paga virava "cobrança ausente" e o
 * status de entrega parava de andar, ambos sem erro. O que estes testes travam:
 * a descoberta da empresa dona vai pelo papel dono, e o trabalho roda dentro
 * de `comEscopo` daquela empresa.
 */

const h = vi.hoisted(() => {
  const escopos: string[] = [];
  return {
    escopos,
    comEscopo: vi.fn(async (org: string, fn: () => unknown) => {
      escopos.push(org);
      return fn();
    }),
    adminPix: vi.fn(),
    adminWaFindMany: vi.fn(),
    appWaUpdateMany: vi.fn(),
    refreshCharge: vi.fn(),
  };
});

vi.mock("@/lib/db-rls", () => ({ comEscopo: h.comEscopo }));
vi.mock("@/lib/db", () => ({
  prisma: { whatsAppMessage: { updateMany: h.appWaUpdateMany } },
  prismaAdmin: {
    pixCharge: { findFirst: h.adminPix },
    whatsAppMessage: { findMany: h.adminWaFindMany },
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  hit: vi.fn(async () => ({ ok: true })),
  clientIp: vi.fn(async () => "127.0.0.1"),
}));
vi.mock("@/lib/webhook-signature", () => ({
  verifyMercadoPagoSignature: () => ({ ok: true, verified: true }),
  verifyMetaSignature: () => ({ ok: true, verified: true }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  h.escopos.length = 0;
});

describe("getChargeByProviderRef", () => {
  it("busca pelo papel dono — é ela que descobre a empresa", async () => {
    const { getChargeByProviderRef } = await import("@/lib/endurance/pix-service");
    h.adminPix.mockResolvedValueOnce({ id: "c1", organizationId: "org_a" });
    const c = await getChargeByProviderRef("mp_123");
    expect(c?.organizationId).toBe("org_a");
    expect(h.adminPix).toHaveBeenCalledWith({ where: { providerRef: "mp_123" } });
  });

  it("referência vazia não consulta o banco", async () => {
    const { getChargeByProviderRef } = await import("@/lib/endurance/pix-service");
    expect(await getChargeByProviderRef("")).toBeNull();
    expect(h.adminPix).not.toHaveBeenCalled();
  });
});

describe("webhook PIX", () => {
  it("reconsulta a cobrança DENTRO do escopo da empresa dona", async () => {
    vi.resetModules();
    vi.doMock("@/lib/endurance/pix-service", () => ({
      getChargeByProviderRef: vi.fn(async () => ({
        id: "c1",
        organizationId: "org_dona",
      })),
      refreshCharge: h.refreshCharge.mockImplementation(async (c) => {
        // A gravação só vale se o escopo já estiver aberto quando ela roda.
        expect(h.escopos).toEqual(["org_dona"]);
        return c;
      }),
    }));
    const { POST } = await import("@/app/api/pix/webhook/route");
    const res = await POST(
      new Request("http://local/api/pix/webhook?type=payment&data.id=mp_1", {
        method: "POST",
      }),
    );
    expect(res.status).toBe(200);
    expect(h.refreshCharge).toHaveBeenCalledTimes(1);
    expect(h.comEscopo).toHaveBeenCalledWith("org_dona", expect.any(Function));
    vi.doUnmock("@/lib/endurance/pix-service");
  });
});

describe("updateMessageStatusByRef", () => {
  async function carregar() {
    vi.resetModules();
    return import("@/lib/endurance/whatsapp-service");
  }

  it("descobre a empresa pelo papel dono e grava no escopo dela", async () => {
    const { updateMessageStatusByRef } = await carregar();
    h.adminWaFindMany.mockResolvedValueOnce([{ organizationId: "org_a" }]);
    h.appWaUpdateMany.mockImplementationOnce(async () => {
      expect(h.escopos).toEqual(["org_a"]);
      return { count: 1 };
    });
    expect(await updateMessageStatusByRef("wamid.1", "entregue")).toBe(1);
    expect(h.appWaUpdateMany).toHaveBeenCalledWith({
      where: {
        providerRef: "wamid.1",
        organizationId: "org_a",
        status: { in: ["enfileirado", "enviado"] },
      },
      data: { status: "entregue" },
    });
  });

  it("status atrasado não rebaixa: 'entregue' depois de 'lido' não alcança a linha", async () => {
    const { STATUS_ANTERIORES } = await carregar();
    expect(STATUS_ANTERIORES.entregue).not.toContain("lido");
    expect(STATUS_ANTERIORES.enviado).not.toContain("entregue");
    expect(STATUS_ANTERIORES.falha).not.toContain("lido");
    expect(STATUS_ANTERIORES.lido).toContain("entregue");
  });

  it("status desconhecido ou referência vazia não toca o banco", async () => {
    const { updateMessageStatusByRef } = await carregar();
    expect(await updateMessageStatusByRef("wamid.1", "aberto")).toBe(0);
    expect(await updateMessageStatusByRef("", "lido")).toBe(0);
    expect(h.adminWaFindMany).not.toHaveBeenCalled();
  });

  it("mensagem de outra empresa com o mesmo id: cada uma no próprio escopo", async () => {
    const { updateMessageStatusByRef } = await carregar();
    h.adminWaFindMany.mockResolvedValueOnce([
      { organizationId: "org_a" },
      { organizationId: "org_b" },
    ]);
    h.appWaUpdateMany.mockResolvedValue({ count: 1 });
    expect(await updateMessageStatusByRef("wamid.x", "lido")).toBe(2);
    expect(h.escopos).toEqual(["org_a", "org_b"]);
    const orgs = h.appWaUpdateMany.mock.calls.map(
      (c) => (c[0] as { where: { organizationId: string } }).where.organizationId,
    );
    expect(orgs).toEqual(["org_a", "org_b"]);
  });
});
