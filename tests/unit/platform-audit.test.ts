import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Trilha de auditoria da plataforma.
 *
 * O que estes testes guardam não é formatação: é que a trilha do catálogo
 * comercial NÃO escreva na organização de um cliente, que ela sobreviva à
 * remoção do usuário que fez a mudança, e que uma falha ao auditar não desfaça
 * a mudança de preço que já foi gravada.
 */

const { prismaAdmin } = vi.hoisted(() => ({
  prismaAdmin: {
    platformAuditLog: {
      create: vi.fn(),
      findMany: vi.fn(),
      groupBy: vi.fn(),
    },
  },
}));

vi.mock("@/lib/db", () => ({ prismaAdmin, prisma: prismaAdmin }));

import {
  auditarPlataforma,
  listarTrilhaDaPlataforma,
  acoesRegistradas,
  LIMITE_DA_TRILHA,
} from "@/lib/endurance/platform-audit";

const ADMIN = {
  sub: "usr_1",
  name: "Kayky",
  email: "dono@endurance.app",
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaAdmin.platformAuditLog.create.mockResolvedValue({ id: "pa_1" });
  prismaAdmin.platformAuditLog.findMany.mockResolvedValue([]);
  prismaAdmin.platformAuditLog.groupBy.mockResolvedValue([]);
});

describe("gravação", () => {
  it("não carimba organização nenhuma na entrada", async () => {
    // O ponto inteiro do T2: a ação é da plataforma, não de um tenant.
    await auditarPlataforma(ADMIN, "plan.version.create", "flex v2", "pv_2");
    const { data } = prismaAdmin.platformAuditLog.create.mock.calls[0][0];
    expect(data).not.toHaveProperty("organizationId");
    expect(data.actorEmail).toBe("dono@endurance.app");
    expect(data.action).toBe("plan.version.create");
    expect(data.targetId).toBe("pv_2");
  });

  it("guarda o e-mail, que é o que autoriza, junto do id de usuário", async () => {
    // Administrador removido do banco não apaga o que ele fez: o e-mail
    // continua respondendo "quem mudou o preço".
    await auditarPlataforma(ADMIN, "plan.status", "flex → active");
    const { data } = prismaAdmin.platformAuditLog.create.mock.calls[0][0];
    expect(data.actorId).toBe("usr_1");
    expect(data.actorEmail).toBe("dono@endurance.app");
  });

  it("sessão sem id de usuário grava a entrada mesmo assim", async () => {
    await auditarPlataforma({ ...ADMIN, sub: "" }, "plan.create", "x");
    const { data } = prismaAdmin.platformAuditLog.create.mock.calls[0][0];
    expect(data.actorId).toBeNull();
    expect(data.actorEmail).toBe("dono@endurance.app");
  });

  it("sem alvo grava nulo, não a string 'undefined'", async () => {
    await auditarPlataforma(ADMIN, "plan.create", "x");
    expect(
      prismaAdmin.platformAuditLog.create.mock.calls[0][0].data.targetId,
    ).toBeNull();
  });

  it("falha ao auditar NÃO propaga — o preço já foi gravado", async () => {
    // Lançar aqui faria a server action devolver erro depois de a mudança
    // estar no banco: o administrador tentaria de novo e criaria uma segunda
    // versão do plano.
    prismaAdmin.platformAuditLog.create.mockRejectedValue(
      new Error("tabela não existe"),
    );
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      auditarPlataforma(ADMIN, "plan.create", "x"),
    ).resolves.toBeUndefined();
    expect(erro).toHaveBeenCalled();
    erro.mockRestore();
  });
});

describe("leitura", () => {
  it("vem do mais recente para o mais antigo", async () => {
    await listarTrilhaDaPlataforma();
    expect(prismaAdmin.platformAuditLog.findMany.mock.calls[0][0].orderBy).toEqual(
      { createdAt: "desc" },
    );
  });

  it("sem filtro não restringe por ação", async () => {
    await listarTrilhaDaPlataforma();
    expect(
      prismaAdmin.platformAuditLog.findMany.mock.calls[0][0].where,
    ).toBeUndefined();
  });

  it("filtra por ação quando pedido", async () => {
    await listarTrilhaDaPlataforma({ action: "plan.status" });
    expect(prismaAdmin.platformAuditLog.findMany.mock.calls[0][0].where).toEqual({
      action: "plan.status",
    });
  });

  it("limite pedido acima do teto é cortado no teto", async () => {
    await listarTrilhaDaPlataforma({ limite: 100_000 });
    expect(prismaAdmin.platformAuditLog.findMany.mock.calls[0][0].take).toBe(
      LIMITE_DA_TRILHA,
    );
  });

  it("limite zero ou negativo não vira consulta sem teto", async () => {
    await listarTrilhaDaPlataforma({ limite: 0 });
    expect(prismaAdmin.platformAuditLog.findMany.mock.calls[0][0].take).toBe(1);
    await listarTrilhaDaPlataforma({ limite: -5 });
    expect(prismaAdmin.platformAuditLog.findMany.mock.calls[1][0].take).toBe(1);
  });

  it("devolve as ações distintas para montar o filtro", async () => {
    prismaAdmin.platformAuditLog.groupBy.mockResolvedValue([
      { action: "plan.create" },
      { action: "plan.version.create" },
    ]);
    expect(await acoesRegistradas()).toEqual([
      "plan.create",
      "plan.version.create",
    ]);
  });
});
