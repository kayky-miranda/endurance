import { describe, it, expect, vi, beforeEach } from "vitest";

const { isAuthorizedCron, verificarStorage } = vi.hoisted(() => ({
  isAuthorizedCron: vi.fn(() => true),
  verificarStorage: vi.fn(),
}));
vi.mock("@/lib/cron-auth", () => ({ isAuthorizedCron }));
vi.mock("@/lib/storage-check", () => ({ verificarStorage }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { GET } from "@/app/api/cron/storage-check/route";

const req = () => new Request("http://local/api/cron/storage-check");

beforeEach(() => vi.clearAllMocks());

describe("cron storage-check", () => {
  it("sem o segredo do cron: 401 e não grava nada no bucket", async () => {
    isAuthorizedCron.mockReturnValueOnce(false);
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(verificarStorage).not.toHaveBeenCalled();
  });

  it("bucket ok: 200", async () => {
    verificarStorage.mockResolvedValue({
      ok: true, testavel: true, faltando: [], caminho: "diagnostico/x",
      etapas: [{ etapa: "gravacao", ok: true, detalhe: "" }],
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("não testável NÃO responde 200 — 'não testei' não é 'passou'", async () => {
    verificarStorage.mockResolvedValue({
      ok: false, testavel: false, faltando: ["STORAGE_S3_BUCKET"], caminho: "x", etapas: [],
    });
    const res = await GET(req());
    expect(res.status).toBe(503);
  });

  it("a resposta não expõe o caminho do objeto nem o detalhe do endpoint", async () => {
    verificarStorage.mockResolvedValue({
      ok: false, testavel: true, faltando: [], caminho: "diagnostico/segredo",
      etapas: [{ etapa: "gravacao", ok: false, detalhe: "https://conta.r2/endpoint 403" }],
    });
    const corpo = JSON.stringify(await (await GET(req())).json());
    expect(corpo).not.toContain("diagnostico/segredo");
    expect(corpo).not.toContain("r2/endpoint");
  });
});
