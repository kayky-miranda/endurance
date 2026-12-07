import "server-only";
import { prisma } from "@/lib/db";

/**
 * Fonte única de verdade do estado do sistema. Consumida pelo endpoint
 * /api/health (uptime externo, JSON) e pela página pública /status (humanos).
 *
 * `down` = dependência crítica caiu (afeta `ok`). `info` = nota de
 * configuração que não derruba o serviço (ex.: e-mail em modo stub).
 */

export type CheckLevel = "ok" | "down" | "info";

export interface HealthCheck {
  key: string;
  label: string;
  level: CheckLevel;
  detail: string;
  latencyMs?: number;
}

export interface HealthReport {
  /** true se nenhuma dependência crítica está `down`. */
  ok: boolean;
  checks: HealthCheck[];
  uptimeSec: number;
  version: string;
  checkedAt: string;
}

async function checkDatabase(): Promise<HealthCheck> {
  const t = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    const latencyMs = Date.now() - t;
    return {
      key: "database",
      label: "Banco de dados",
      level: "ok",
      detail: `Operacional · ${latencyMs}ms`,
      latencyMs,
    };
  } catch {
    return {
      key: "database",
      label: "Banco de dados",
      level: "down",
      detail: "Sem conexão",
    };
  }
}

/**
 * O catálogo comercial está vindo do BANCO ou do recuo em TypeScript?
 *
 * A vitrine cai no catálogo TypeScript quando o banco não responde pelo
 * catálogo, e cai **em silêncio**, de propósito: a página de preços no ar
 * vale mais que um erro. O preço que o visitante vê, porém, passa a ser o do
 * código, não o que o painel publica — e de fora as duas situações são
 * indistinguíveis, porque `/precos` responde 200 nas duas.
 *
 * Isto aconteceu de verdade: migração e seed aplicados, catálogo correto no
 * banco conferido por script, e a produção servindo os planos antigos sem
 * um único erro visível. Levou meia hora de investigação às cegas para
 * suspeitar da coisa certa. Daqui em diante a resposta é uma requisição.
 *
 * Nível `info`, nunca `down`: o recuo é degradação, não queda, e marcar
 * como `down` faria o monitor de uptime acusar incidente de um site que
 * está de pé.
 */
async function checkCatalogo(): Promise<HealthCheck> {
  try {
    const n = await prisma.plan.count({ where: { status: "active" } });
    return {
      key: "catalogo",
      label: "Catálogo comercial",
      level: n > 0 ? "ok" : "info",
      detail:
        n > 0
          ? `Do banco · ${n} plano(s) publicado(s)`
          : "Banco sem plano publicado — a vitrine usa o catálogo do código",
    };
  } catch (e) {
    return {
      key: "catalogo",
      label: "Catálogo comercial",
      level: "info",
      detail:
        "Indisponível no banco — a vitrine usa o catálogo do código. " +
        (e instanceof Error && e.message.includes("does not exist")
          ? "As tabelas não existem: falta migrar."
          : "Ver DEPLOY.md §6."),
    };
  }
}

function checkEmail(): HealthCheck {
  const configured = Boolean(process.env.RESEND_API_KEY);
  return {
    key: "email",
    label: "E-mail transacional",
    level: configured ? "ok" : "info",
    detail: configured
      ? "Operacional (Resend)"
      : "Modo stub — sem RESEND_API_KEY",
  };
}

export async function getHealthReport(): Promise<HealthReport> {
  const checks: HealthCheck[] = [
    await checkDatabase(),
    await checkCatalogo(),
    checkEmail(),
  ];

  return {
    ok: checks.every((c) => c.level !== "down"),
    checks,
    uptimeSec: Math.floor(process.uptime()),
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "dev",
    checkedAt: new Date().toISOString(),
  };
}
