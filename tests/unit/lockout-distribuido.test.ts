import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * S1 (auditoria 10/12): o bloqueio por e-mail após 5 senhas erradas ficava em
 * memória de CADA instância — na Vercel, quase nunca disparava. Com o Upstash,
 * o contador é um só. Redis simulado por um fetch falso com estado.
 */
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const redis = new Map<string, { v: number; exp: number }>();
function fakeUpstash() {
  return vi.fn(async (_url: string, init: RequestInit) => {
    const cmds = JSON.parse(String(init.body)) as (string | number)[][];
    const out = cmds.map(([cmd, key, a, b]) => {
      const k = String(key);
      const cur = redis.get(k);
      const vivo = cur && cur.exp > Date.now() ? cur : undefined;
      if (cmd === "INCR") {
        const v = (vivo?.v ?? 0) + 1;
        redis.set(k, { v, exp: vivo?.exp ?? Number.MAX_SAFE_INTEGER });
        return { result: v };
      }
      if (cmd === "PEXPIRE") {
        if (b === "NX" && vivo && vivo.exp !== Number.MAX_SAFE_INTEGER) return { result: 0 };
        redis.set(k, { v: vivo?.v ?? 0, exp: Date.now() + Number(a) });
        return { result: 1 };
      }
      if (cmd === "GET") return { result: vivo ? String(vivo.v) : null };
      if (cmd === "PTTL") return { result: vivo ? vivo.exp - Date.now() : -2 };
      return { result: null };
    });
    return new Response(JSON.stringify(out));
  });
}

describe("lockout distribuído (Upstash)", () => {
  beforeEach(() => {
    redis.clear();
    vi.resetModules();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis.test");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "tok");
    vi.stubGlobal("fetch", fakeUpstash());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("5 falhas vistas por QUALQUER instância bloqueiam o e-mail", async () => {
    // Duas "instâncias": dois carregamentos do módulo, memórias separadas.
    const inst1 = await import("@/lib/rate-limit");
    vi.resetModules();
    const inst2 = await import("@/lib/rate-limit");
    const k = "login:fail:ana@x.com";
    await inst1.registrarFalha(k, 15 * 60_000);
    await inst2.registrarFalha(k, 15 * 60_000);
    await inst1.registrarFalha(k, 15 * 60_000);
    await inst2.registrarFalha(k, 15 * 60_000);
    expect((await inst1.peekFalhas(k, 5)).ok).toBe(true);
    await inst2.registrarFalha(k, 15 * 60_000);
    const v = await inst1.peekFalhas(k, 5);
    expect(v.ok).toBe(false);
    expect(v.retryAfterSec).toBeGreaterThan(800);
  });

  it("a janela começa na 1ª falha e não se estende (PEXPIRE NX)", async () => {
    const rl = await import("@/lib/rate-limit");
    await rl.registrarFalha("k", 60_000);
    const exp1 = redis.get("lf:k")!.exp;
    await new Promise((r) => setTimeout(r, 5));
    await rl.registrarFalha("k", 60_000);
    expect(redis.get("lf:k")!.exp).toBe(exp1);
  });

  it("Redis fora do ar: cai na memória em vez de liberar sem limite", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    const rl = await import("@/lib/rate-limit");
    for (let i = 0; i < 5; i++) await rl.registrarFalha("k2", 60_000);
    expect((await rl.peekFalhas("k2", 5)).ok).toBe(false);
  });
});
