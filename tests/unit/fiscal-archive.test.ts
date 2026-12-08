import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Reemissão depois de cancelar (ABR-02, D59): a nota cancelada vai para o
 * arquivo ANTES de a nova ocupar a linha da venda, e na mesma transação.
 */
const h = vi.hoisted(() => {
  const ordem: string[] = [];
  const tx = {
    fiscalDocument: {
      findUnique: vi.fn(),
      upsert: vi.fn(async (a: { create: { chave: string } }) => {
        ordem.push("upsert");
        return { id: "doc_1", chave: a.create.chave };
      }),
    },
    fiscalDocumentArchive: {
      create: vi.fn(async () => {
        ordem.push("arquivo");
        return {};
      }),
    },
  };
  return { ordem, tx, orgTx: vi.fn(async (_org: string, fn: (t: unknown) => unknown) => fn(tx)) };
});

vi.mock("@/lib/db", () => ({ orgTx: h.orgTx }));

import { gravarDocumentoFiscal, arquivarCanceladoDaVenda } from "@/lib/endurance/fiscal-archive";

const cancelada = {
  id: "doc_1",
  organizationId: "org_a",
  saleId: "sale_1",
  modelo: "65",
  serie: 1,
  numero: 10,
  chave: "CHAVE_VELHA",
  status: "cancelada",
  ambiente: "2",
  protocolo: "P1",
  qrCode: "Q",
  xml: "<xml velho/>",
  valorTotal: "25.00",
  motivoCancel: "erro de digitação no item",
  provider: "focusnfe",
  providerRef: "sale_1",
  danfeUrl: "",
  xmlUrlProvider: "https://x/velho.xml",
  dataEmissao: new Date("2026-12-01T10:00:00Z"),
  dataAutorizacao: new Date("2026-12-01T10:00:01Z"),
  dataCancel: new Date("2026-12-01T11:00:00Z"),
};

const args = (chave: string) => ({
  where: { saleId: "sale_1" },
  create: { organizationId: "org_a", saleId: "sale_1", serie: 1, numero: 11, chave, ambiente: "2", valorTotal: "25.00" },
  update: { chave, status: "autorizada", motivoCancel: "", dataCancel: null },
});

beforeEach(() => {
  vi.clearAllMocks();
  h.ordem.length = 0;
});

describe("gravarDocumentoFiscal", () => {
  it("venda com nota cancelada: arquiva a cancelada inteira e só então grava a nova", async () => {
    h.tx.fiscalDocument.findUnique.mockResolvedValueOnce(cancelada);
    await gravarDocumentoFiscal("org_a", args("CHAVE_NOVA"));

    expect(h.ordem).toEqual(["arquivo", "upsert"]);
    expect(h.orgTx).toHaveBeenCalledWith("org_a", expect.any(Function));
    const copia = (h.tx.fiscalDocumentArchive.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(copia).toMatchObject({
      originalId: "doc_1",
      chave: "CHAVE_VELHA",
      xml: "<xml velho/>",
      protocolo: "P1",
      motivoCancel: "erro de digitação no item",
      dataCancel: cancelada.dataCancel,
      xmlUrlProvider: "https://x/velho.xml",
      substituidoPorChave: "CHAVE_NOVA",
    });
  });

  it("primeira emissão da venda: nada a arquivar", async () => {
    h.tx.fiscalDocument.findUnique.mockResolvedValueOnce(null);
    await gravarDocumentoFiscal("org_a", args("CHAVE_NOVA"));
    expect(h.ordem).toEqual(["upsert"]);
  });

  it("nota AUTORIZADA nunca é arquivada (não é substituição)", async () => {
    h.tx.fiscalDocument.findUnique.mockResolvedValueOnce({ ...cancelada, status: "autorizada" });
    await gravarDocumentoFiscal("org_a", args("CHAVE_NOVA"));
    expect(h.tx.fiscalDocumentArchive.create).not.toHaveBeenCalled();
  });

  it("a mesma chave voltando não duplica o arquivo", async () => {
    h.tx.fiscalDocument.findUnique.mockResolvedValueOnce(cancelada);
    expect(await arquivarCanceladoDaVenda(h.tx as never, "sale_1", "CHAVE_VELHA")).toBe(false);
  });

  it("se o arquivo falhar, a nova emissão NÃO é gravada", async () => {
    h.tx.fiscalDocument.findUnique.mockResolvedValueOnce(cancelada);
    h.tx.fiscalDocumentArchive.create.mockRejectedValueOnce(new Error("falhou"));
    await expect(gravarDocumentoFiscal("org_a", args("CHAVE_NOVA"))).rejects.toThrow();
    expect(h.tx.fiscalDocument.upsert).not.toHaveBeenCalled();
  });
});
