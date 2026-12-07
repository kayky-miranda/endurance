import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * As dependências que degradam em silêncio.
 *
 * Storage, Redis e Sentry são opcionais de propósito: sem eles o app funciona
 * pior, não para. Essa escolha é certa para o cliente e traiçoeira para quem
 * opera — `BLOCKERS.md` passou 148 dias afirmando que as três credenciais
 * faltavam, e elas estavam no Vercel desde o início. Ninguém errou: a única
 * forma de saber era abrir o painel de variáveis e ler linha por linha.
 *
 * O que estes testes guardam é a propriedade que conserta isso de verdade: o
 * app RESPONDE em qual dos dois modos está. E guardam a outra metade, que é
 * igualmente fácil de errar: o nível nunca pode ser `down`, senão o monitor de
 * uptime passa a acordar alguém de madrugada por causa de um bucket ausente
 * num app que está no ar e vendendo.
 */

const { prisma } = vi.hoisted(() => ({
  prisma: { $queryRaw: vi.fn(), plan: { count: vi.fn() } },
}));
vi.mock("@/lib/db", () => ({ prisma, prismaAdmin: prisma }));

const VARS = [
  "STORAGE_S3_ENDPOINT",
  "STORAGE_S3_BUCKET",
  "STORAGE_S3_ACCESS_KEY_ID",
  "STORAGE_S3_SECRET_ACCESS_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "SENTRY_DSN",
  "NEXT_PUBLIC_SENTRY_DSN",
  "RESEND_API_KEY",
] as const;

const original: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$queryRaw.mockResolvedValue([{ "1": 1 }]);
  prisma.plan.count.mockResolvedValue(3);
  for (const v of VARS) {
    original[v] = process.env[v];
    delete process.env[v];
  }
});

afterEach(() => {
  for (const v of VARS) {
    if (original[v] === undefined) delete process.env[v];
    else process.env[v] = original[v];
  }
});

async function relatorio() {
  // Import dinâmico a cada caso: o módulo lê `process.env` na chamada, não no
  // topo, mas reimportar deixa o teste imune a isso mudar.
  const { getHealthReport } = await import("@/lib/health");
  return getHealthReport();
}

function acha(r: Awaited<ReturnType<typeof relatorio>>, key: string) {
  const c = r.checks.find((x) => x.key === key);
  expect(c, `check ${key} não existe no relatório`).toBeDefined();
  return c!;
}

describe("storage durável", () => {
  it("sem credencial, avisa que o disco é efêmero e diz o que falta", async () => {
    const c = acha(await relatorio(), "storage");
    expect(c.level).toBe("info");
    expect(c.detail).toMatch(/efêmero/i);
    expect(c.detail).toMatch(/endpoint/);
    expect(c.detail).toMatch(/bucket/);
  });

  it("com credencial completa, confirma que o arquivo sobrevive ao deploy", async () => {
    process.env.STORAGE_S3_ENDPOINT = "https://conta.r2.cloudflarestorage.com";
    process.env.STORAGE_S3_BUCKET = "endurance";
    process.env.STORAGE_S3_ACCESS_KEY_ID = "x";
    process.env.STORAGE_S3_SECRET_ACCESS_KEY = "y";
    const c = acha(await relatorio(), "storage");
    expect(c.level).toBe("ok");
    expect(c.detail).toMatch(/sobrevivem ao deploy/);
  });

  it("mostra o host do bucket, nunca a credencial", async () => {
    process.env.STORAGE_S3_ENDPOINT = "https://conta.r2.cloudflarestorage.com";
    process.env.STORAGE_S3_BUCKET = "endurance";
    process.env.STORAGE_S3_ACCESS_KEY_ID = "AKIAIOSFODNN7EXAMPLE";
    process.env.STORAGE_S3_SECRET_ACCESS_KEY = "segredo-que-nao-pode-aparecer";
    const c = acha(await relatorio(), "storage");
    expect(c.detail).toContain("conta.r2.cloudflarestorage.com");
    expect(c.detail).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(c.detail).not.toContain("segredo-que-nao-pode-aparecer");
  });

  it("credencial pela metade conta como ausente, não como presente", async () => {
    // Meio configurado é o pior estado: o código cai no disco local, mas quem
    // vê "bucket definido" no painel acha que está salvo.
    process.env.STORAGE_S3_ENDPOINT = "https://conta.r2.cloudflarestorage.com";
    process.env.STORAGE_S3_BUCKET = "endurance";
    const c = acha(await relatorio(), "storage");
    expect(c.level).toBe("info");
    expect(c.detail).toMatch(/chave/);
    expect(c.detail).toMatch(/segredo/);
  });
});

describe("rate limit compartilhado", () => {
  it("sem Redis, avisa que o limite real é múltiplo do configurado", async () => {
    const c = acha(await relatorio(), "cache");
    expect(c.level).toBe("info");
    expect(c.detail).toMatch(/múltiplo/);
  });

  it("com Redis, o limite vale para todas as instâncias", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://x.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "t";
    const c = acha(await relatorio(), "cache");
    expect(c.level).toBe("ok");
    expect(c.detail).toMatch(/todas as instâncias/);
  });
});

describe("relato de erros", () => {
  it("sem DSN nenhuma, diz que erro nenhum sai da máquina", async () => {
    const c = acha(await relatorio(), "observabilidade");
    expect(c.level).toBe("info");
    expect(c.detail).toMatch(/erro nenhum sai/);
  });

  it("DSN só no servidor: avisa que o navegador falha sem registro", async () => {
    // Este é o estado real de produção, e é o que torna o aviso necessário:
    // metade configurado parece configurado no painel do Vercel.
    process.env.SENTRY_DSN = "https://exemplo@o0.ingest.sentry.io/1";
    const c = acha(await relatorio(), "observabilidade");
    expect(c.level).toBe("ok");
    expect(c.detail).toMatch(/só no servidor/);
  });

  it("os dois lados configurados: nenhuma ressalva", async () => {
    process.env.SENTRY_DSN = "https://exemplo@o0.ingest.sentry.io/1";
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://exemplo@o0.ingest.sentry.io/1";
    const c = acha(await relatorio(), "observabilidade");
    expect(c.level).toBe("ok");
    expect(c.detail).toMatch(/servidor e no navegador/);
  });
});

describe("nenhuma dependência opcional derruba o app", () => {
  it("com as três ausentes, o relatório continua ok", async () => {
    // A regra: `down` é para o que impede o app de funcionar. Bucket, Redis e
    // Sentry ausentes degradam — e um monitor de uptime não pode acordar
    // ninguém por causa disso num app que está vendendo.
    const r = await relatorio();
    expect(r.ok).toBe(true);
    for (const k of ["storage", "cache", "observabilidade"]) {
      expect(acha(r, k).level).not.toBe("down");
    }
  });
});
