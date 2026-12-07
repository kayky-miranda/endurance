import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * Autorização do painel de plataforma.
 *
 * O que estes testes guardam: quem abre `/admin` precifica TODOS os clientes.
 * O erro a evitar é o papel de tenant virar papel de plataforma — se OWNER
 * bastasse, o dono de qualquer mercado baixaria o preço do próprio plano.
 */

const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }));
const { redirect } = vi.hoisted(() => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("@/lib/auth", () => ({ getSession }));
vi.mock("next/navigation", () => ({ redirect }));

import {
  eAdministradorDePlataforma,
  administradoresConfigurados,
  requirePlatformAdmin,
  requirePlatformAdminPage,
} from "@/lib/endurance/platform-admin";

const original = process.env.PLATFORM_ADMIN_EMAILS;

function lista(v: string | undefined) {
  if (v === undefined) delete process.env.PLATFORM_ADMIN_EMAILS;
  else process.env.PLATFORM_ADMIN_EMAILS = v;
}

function sessao(over: Record<string, unknown> = {}) {
  getSession.mockResolvedValue({
    sub: "u1",
    name: "Kayky",
    email: "dono@endurance.app",
    role: "OWNER",
    org: "org_1",
    slug: "espaco",
    emailVerified: true,
    ...over,
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => lista(original));

describe("eAdministradorDePlataforma", () => {
  it("ambiente sem a variável não libera ninguém", () => {
    lista(undefined);
    expect(administradoresConfigurados()).toEqual([]);
    expect(eAdministradorDePlataforma("dono@endurance.app")).toBe(false);
  });

  it("lista vazia não libera ninguém", () => {
    lista("   ");
    expect(eAdministradorDePlataforma("dono@endurance.app")).toBe(false);
  });

  it("ignora caixa e espaços em volta", () => {
    lista(" Dono@Endurance.App , outro@x.com ");
    expect(eAdministradorDePlataforma("dono@endurance.app")).toBe(true);
    expect(eAdministradorDePlataforma("  OUTRO@X.COM ")).toBe(true);
  });

  it("não casa por prefixo nem por domínio", () => {
    lista("dono@endurance.app");
    expect(eAdministradorDePlataforma("dono@endurance.app.br")).toBe(false);
    expect(eAdministradorDePlataforma("outro@endurance.app")).toBe(false);
    expect(eAdministradorDePlataforma("dono")).toBe(false);
  });
});

describe("requirePlatformAdmin", () => {
  it("OWNER de tenant NÃO entra só por ser OWNER", async () => {
    lista("plataforma@endurance.app");
    sessao({ role: "OWNER", email: "dono@mercado.com" });
    const r = await requirePlatformAdmin();
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/restrito/) });
  });

  it("libera e-mail na lista com sessão verificada", async () => {
    lista("plataforma@endurance.app");
    sessao({ email: "plataforma@endurance.app" });
    const r = await requirePlatformAdmin();
    expect(r.ok).toBe(true);
  });

  it("exige e-mail verificado: o endereço é a credencial aqui", async () => {
    lista("plataforma@endurance.app");
    sessao({ email: "plataforma@endurance.app", emailVerified: false });
    const r = await requirePlatformAdmin();
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/Confirme/) });
  });

  it("sem sessão não entra, mesmo com o e-mail na lista", async () => {
    lista("plataforma@endurance.app");
    getSession.mockResolvedValue(null);
    const r = await requirePlatformAdmin();
    expect(r).toEqual({ ok: false, error: "Sessão expirada." });
  });
});

describe("requirePlatformAdminPage", () => {
  it("manda para /entrar quem não tem sessão", async () => {
    lista("plataforma@endurance.app");
    getSession.mockResolvedValue(null);
    await expect(requirePlatformAdminPage()).rejects.toThrow(
      "REDIRECT:/entrar?next=/admin",
    );
  });

  it("manda para a raiz quem tem sessão sem autorização", async () => {
    // Não existe tela de "acesso negado" de propósito: confirmar que o painel
    // existe para um cliente curioso é dizer onde atacar.
    lista("plataforma@endurance.app");
    sessao({ email: "dono@mercado.com" });
    await expect(requirePlatformAdminPage()).rejects.toThrow("REDIRECT:/");
  });

  it("devolve a sessão para o administrador", async () => {
    lista("plataforma@endurance.app");
    sessao({ email: "plataforma@endurance.app" });
    const s = await requirePlatformAdminPage();
    expect(s.email).toBe("plataforma@endurance.app");
    expect(redirect).not.toHaveBeenCalled();
  });
});
