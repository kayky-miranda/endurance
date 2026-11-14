import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Conferência de estoque: máquina de estados + regra de ouro (nenhum ajuste
 * durante a contagem; ajuste só na efetivação de uma conferência aprovada,
 * pela divergência, via razão).
 */

const { prisma, applyStockMovement, orgTx } = vi.hoisted(() => {
  const prisma = {
    stockCount: { findFirst: vi.fn(), update: vi.fn(), count: vi.fn() },
    stockCountItem: {
      updateMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    product: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  };
  // `orgTx` entrega o próprio prisma mockado no lugar do `tx`.
  const orgTx = vi.fn(
    async (_org: string, fn: (tx: typeof prisma) => unknown) => fn(prisma),
  );
  return { prisma, applyStockMovement: vi.fn(), orgTx };
});

vi.mock("@/lib/db", () => ({ prisma, orgTx }));
vi.mock("@/lib/endurance/money", () => ({ money: (n: number) => Number(n) }));
vi.mock("@/lib/endurance/stock-ledger", () => ({ applyStockMovement }));

import {
  canTransition,
  transition,
  adjustCount,
  scanItem,
} from "@/lib/endurance/stock-count";

const ORG = "org1";
const ACTOR = { id: "u1", name: "Ana" };

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({
      product: {},
      stockCount: { update: prisma.stockCount.update },
    }),
  );
});

describe("máquina de estados", () => {
  it("permite só as transições válidas", () => {
    expect(canTransition("rascunho", "em_conferencia")).toBe(true);
    expect(canTransition("em_conferencia", "aguardando_aprovacao")).toBe(true);
    expect(canTransition("aguardando_aprovacao", "aprovada")).toBe(true);
    expect(canTransition("aprovada", "ajustada")).toBe(true);
    // inválidas — não pode pular etapas nem mexer no que já foi ajustado
    expect(canTransition("rascunho", "aprovada")).toBe(false);
    expect(canTransition("em_conferencia", "ajustada")).toBe(false);
    expect(canTransition("ajustada", "cancelada")).toBe(false);
    expect(canTransition("cancelada", "em_conferencia")).toBe(false);
  });

  it("bloqueia transição inválida no serviço", async () => {
    prisma.stockCount.findFirst.mockResolvedValue({ id: "c1", status: "rascunho" });
    const res = await transition(ORG, "c1", "ajustada", ACTOR);
    expect(res.ok).toBe(false);
    expect(prisma.stockCount.update).not.toHaveBeenCalled();
  });

  it("aprovação grava quem aprovou e quando", async () => {
    prisma.stockCount.findFirst.mockResolvedValue({
      id: "c1",
      status: "aguardando_aprovacao",
    });
    const res = await transition(ORG, "c1", "aprovada", ACTOR);
    expect(res.ok).toBe(true);
    const data = prisma.stockCount.update.mock.calls[0][0].data;
    expect(data.status).toBe("aprovada");
    expect(data.approvedById).toBe("u1");
    expect(data.approvedAt).toBeInstanceOf(Date);
  });
});

describe("scanItem — leitura por scanner (hands-free)", () => {
  beforeEach(() => {
    prisma.stockCount.findFirst.mockResolvedValue({ status: "em_conferencia" });
    prisma.product.findFirst.mockResolvedValue({
      id: "p1",
      name: "Arroz 5kg",
      barcode: "789",
      sku: "SKU1",
      category: "Mercearia",
      stock: 10,
      cost: 5,
    });
  });

  it("código não cadastrado → erro claro com notFound", async () => {
    prisma.product.findFirst.mockResolvedValue(null);
    const res = await scanItem(ORG, "c1", "000");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.notFound).toBe(true);
  });

  it("primeiro bipe cria a linha com quantidade 1", async () => {
    prisma.stockCountItem.findUnique.mockResolvedValue(null);
    prisma.stockCountItem.create.mockResolvedValue({
      id: "i1",
      productId: "p1",
      productName: "Arroz 5kg",
      barcode: "789",
      sku: "SKU1",
      category: "Mercearia",
      systemQty: 10,
      countedQty: 1,
      unitCost: 5,
      note: "",
    });
    const res = await scanItem(ORG, "c1", "789");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.created).toBe(true);
      expect(res.item.countedQty).toBe(1);
      expect(res.item.divergence).toBe(-9); // 1 contado − 10 sistema
    }
    expect(prisma.stockCountItem.create).toHaveBeenCalled();
  });

  it("bipe repetido INCREMENTA a mesma linha, de forma atômica no banco", async () => {
    // 1ª chamada: linha existe; 2ª: releitura do estado final pós-incremento.
    prisma.stockCountItem.findUnique
      .mockResolvedValueOnce({ id: "i1" })
      .mockResolvedValueOnce({
        id: "i1",
        productId: "p1",
        productName: "Arroz 5kg",
        barcode: "789",
        sku: "SKU1",
        category: "Mercearia",
        systemQty: 10,
        countedQty: 3,
        unitCost: 5,
        note: "",
      });
    // claim (countedQty null → 1) não pega ninguém; increment soma no banco.
    prisma.stockCountItem.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    const res = await scanItem(ORG, "c1", "789");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.created).toBe(false);
      expect(res.item.countedQty).toBe(3);
    }
    // a soma acontece via increment no UPDATE (seguro com vários operadores)
    expect(prisma.stockCountItem.updateMany.mock.calls[1][0].data.countedQty).toEqual({
      increment: 1,
    });
    expect(prisma.stockCountItem.create).not.toHaveBeenCalled();
  });

  it("linha adicionada mas ainda não contada (null) vira 1 no primeiro bipe", async () => {
    prisma.stockCountItem.findUnique
      .mockResolvedValueOnce({ id: "i1" })
      .mockResolvedValueOnce({
        id: "i1",
        productId: "p1",
        productName: "Arroz 5kg",
        barcode: "789",
        sku: "SKU1",
        category: "Mercearia",
        systemQty: 10,
        countedQty: 1,
        unitCost: 5,
        note: "",
      });
    // claim acerta a linha com countedQty null → nenhum increment depois
    prisma.stockCountItem.updateMany.mockResolvedValueOnce({ count: 1 });
    const res = await scanItem(ORG, "c1", "789");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.item.countedQty).toBe(1);
    expect(prisma.stockCountItem.updateMany).toHaveBeenCalledTimes(1);
    expect(
      prisma.stockCountItem.updateMany.mock.calls[0][0].where.countedQty,
    ).toBeNull();
  });

  it("criação concorrente (P2002) degrada para incremento, sem duplicar linha", async () => {
    prisma.stockCountItem.findUnique
      .mockResolvedValueOnce(null) // ainda não existia ao checar…
      .mockResolvedValueOnce({
        id: "i1",
        productId: "p1",
        productName: "Arroz 5kg",
        barcode: "789",
        sku: "SKU1",
        category: "Mercearia",
        systemQty: 10,
        countedQty: 2,
        unitCost: 5,
        note: "",
      });
    // …mas outro operador criou no meio: o create bate no unique
    prisma.stockCountItem.create.mockRejectedValueOnce(
      Object.assign(new Error("unique"), { code: "P2002" }),
    );
    prisma.stockCountItem.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    const res = await scanItem(ORG, "c1", "789");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.created).toBe(false);
      expect(res.item.countedQty).toBe(2);
    }
  });

  it("recusa leitura fora dos status editáveis", async () => {
    prisma.stockCount.findFirst.mockResolvedValue({ status: "aprovada" });
    const res = await scanItem(ORG, "c1", "789");
    expect(res.ok).toBe(false);
  });
});

describe("adjustCount — efetivação", () => {
  it("recusa se a conferência não está aprovada", async () => {
    prisma.stockCount.findFirst.mockResolvedValue({
      id: "c1",
      status: "aguardando_aprovacao",
      items: [],
    });
    const res = await adjustCount(ORG, "c1", ACTOR);
    expect(res.ok).toBe(false);
    expect(applyStockMovement).not.toHaveBeenCalled();
  });

  it("ajusta só os itens divergentes, pela divergência, via razão inventario", async () => {
    prisma.stockCount.findFirst.mockResolvedValue({
      id: "c1",
      number: "CONF-2026-0001",
      status: "aprovada",
      items: [
        { productId: "p1", systemQty: 10, countedQty: 8, note: "" }, // -2 (perda)
        { productId: "p2", systemQty: 5, countedQty: 5, note: "" }, //  0 (sem ajuste)
        { productId: "p3", systemQty: 0, countedQty: 3, note: "sobra" }, // +3
        { productId: "p4", systemQty: 4, countedQty: null, note: "" }, // não contado
      ],
    });
    const res = await adjustCount(ORG, "c1", ACTOR);
    expect(res.ok).toBe(true);
    expect(res.adjusted).toBe(2); // só p1 e p3

    const calls = applyStockMovement.mock.calls.map((c) => c[1]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      productId: "p1",
      delta: -2,
      reason: "inventario",
      refType: "stock_count",
      allowNegative: true,
    });
    expect(calls[1]).toMatchObject({ productId: "p3", delta: 3, reason: "inventario" });
    // status vira "ajustada"
    const updData = prisma.stockCount.update.mock.calls.at(-1)?.[0].data;
    expect(updData.status).toBe("ajustada");
  });
});
