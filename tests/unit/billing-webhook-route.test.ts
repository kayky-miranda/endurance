import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Roteamento do webhook de cobrança.
 *
 * O caso que este teste existe para travar: o pagamento da cobrança AVULSA
 * (referência "invoice:<id>") chegar em `applyGatewayEvent`. Lá, "active"
 * renova o período da assinatura — pagar a participação do mês giraria o
 * ciclo do cliente, e um atraso nela marcaria a conta inteira como
 * inadimplente.
 */

const { applyGatewayEvent, aplicarEventoDeFatura, comEscopo } = vi.hoisted(() => ({
  applyGatewayEvent: vi.fn(async () => ({ rows: 1, activatedPlan: null, becamePastDue: false })),
  aplicarEventoDeFatura: vi.fn(async (invoiceId: string) => ({
    invoiceId,
    mudou: true,
    orgId: "org_1",
  })),
  comEscopo: vi.fn(async (_org: string, fn: () => unknown) => fn()),
}));

vi.mock("@/lib/endurance/billing-service", () => ({ applyGatewayEvent }));
vi.mock("@/lib/endurance/invoice-charge", () => ({ aplicarEventoDeFatura }));
vi.mock("@/lib/db-rls", () => ({ comEscopo }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/email", () => ({ sendPaymentOverdueEmail: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  hit: vi.fn(async () => ({ ok: true })),
  clientIp: vi.fn(async () => "127.0.0.1"),
}));
vi.mock("@/lib/endurance/billing-providers/asaas", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, verifyAsaasWebhook: () => ({ ok: true, verified: true }) };
});

import { POST } from "@/app/api/billing/webhook/route";

function evento(event: string, externalReference: string) {
  return new Request("http://local/api/billing/webhook", {
    method: "POST",
    body: JSON.stringify({ event, payment: { externalReference } }),
  });
}

beforeEach(() => vi.clearAllMocks());

describe("webhook de cobrança", () => {
  it("pagamento de cobrança AVULSA vai para a fatura e NUNCA para a assinatura", async () => {
    const res = await POST(evento("PAYMENT_RECEIVED", "invoice:inv_1"));
    expect(res.status).toBe(200);
    expect(aplicarEventoDeFatura).toHaveBeenCalledWith("inv_1", "PAYMENT_RECEIVED");
    expect(applyGatewayEvent).not.toHaveBeenCalled();
  });

  it("atraso de cobrança avulsa também não toca a assinatura", async () => {
    await POST(evento("PAYMENT_OVERDUE", "invoice:inv_1"));
    expect(applyGatewayEvent).not.toHaveBeenCalled();
  });

  it("pagamento da ASSINATURA (referência = orgId) segue o caminho de sempre", async () => {
    const res = await POST(evento("PAYMENT_CONFIRMED", "org_1"));
    expect(res.status).toBe(200);
    expect(applyGatewayEvent).toHaveBeenCalledWith("org_1", "active");
    expect(aplicarEventoDeFatura).not.toHaveBeenCalled();
  });

  it("falha ao aplicar o evento de fatura responde 500 para o gateway reentregar", async () => {
    aplicarEventoDeFatura.mockRejectedValueOnce(new Error("banco fora"));
    const res = await POST(evento("PAYMENT_RECEIVED", "invoice:inv_1"));
    expect(res.status).toBe(500);
  });
});
