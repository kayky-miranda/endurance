import { describe, it, expect, vi, beforeEach } from "vitest";
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * B7 — escopo do RLS nas páginas.
 *
 * A causa raiz, provada aqui: `enterWith` DENTRO de uma função assíncrona,
 * depois de um await, não volta para quem chamou. Era assim que o getSession
 * ligava o escopo — e com DB_RLS=on as consultas seguintes saíam sem empresa.
 */
describe("a causa: enterWith depois de await não alcança o chamador", () => {
  it("o chamador continua sem escopo", async () => {
    const als = new AsyncLocalStorage<{ org: string }>();
    async function getSession() {
      await new Promise((r) => setTimeout(r, 1));
      als.enterWith({ org: "A" });
    }
    async function pagina() {
      await getSession();
      return als.getStore();
    }
    expect(await pagina()).toBeUndefined();
  });
});

const cookieStore = { get: vi.fn() };
const cookies = vi.fn(async () => cookieStore);
const verifySession = vi.fn();
vi.mock("next/headers", () => ({ cookies: () => cookies() }));
vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "endurance_session",
  verifySession: (t: string) => verifySession(t),
}));

import { escopoDoRequest } from "@/lib/db-rls";

describe("o conserto: a empresa vem do JWT assinado do request", () => {
  beforeEach(() => {
    cookieStore.get.mockReset();
    verifySession.mockReset();
    cookies.mockImplementation(async () => cookieStore);
  });

  it("cookie válido → empresa do token", async () => {
    cookieStore.get.mockReturnValue({ value: "jwt-ok" });
    verifySession.mockResolvedValue({ org: "org-A", sub: "u1" });
    expect(await escopoDoRequest()).toBe("org-A");
    expect(verifySession).toHaveBeenCalledWith("jwt-ok");
  });

  it("sem cookie → nenhum escopo (o banco devolve vazio: falha fechada)", async () => {
    cookieStore.get.mockReturnValue(undefined);
    expect(await escopoDoRequest()).toBeNull();
    expect(verifySession).not.toHaveBeenCalled();
  });

  it("token adulterado/expirado → nenhum escopo", async () => {
    cookieStore.get.mockReturnValue({ value: "jwt-ruim" });
    verifySession.mockResolvedValue(null);
    expect(await escopoDoRequest()).toBeNull();
  });

  it("fora de um request (script, cron sem cookie) → null, sem lançar", async () => {
    cookies.mockImplementation(async () => {
      throw new Error("cookies() fora do escopo de um request");
    });
    expect(await escopoDoRequest()).toBeNull();
  });
});
