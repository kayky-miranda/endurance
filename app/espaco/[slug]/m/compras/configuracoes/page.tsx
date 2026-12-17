import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { prisma } from "@/lib/db";
import { hasPermission } from "@/lib/endurance/permissions";
import { getPurchaseSettings } from "@/lib/endurance/purchase-docs";
import { listarAprovadores } from "@/lib/endurance/order-approval";
import { loadModule, DeniedModule, EmptyCard } from "../../module-kit";
import ConfigClient from "./config-client";

/** Regras de compras da empresa: aprovação de pedido e conferência (D65). */
export default async function ConfigComprasPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { mod, session, denied } = await loadModule(slug, "compras");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  if (!hasPermission(session.role, session.permissions, "settings.general"))
    return <EmptyCard>Só quem administra as configurações da empresa altera as regras de compras.</EmptyCard>;
  const [cfg, aprovadores, centros, categorias] = await Promise.all([
    getPurchaseSettings(session.org),
    listarAprovadores(session.org),
    prisma.costCenter.findMany({
      where: { organizationId: session.org },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.product.findMany({
      where: { organizationId: session.org, category: { not: "" } },
      distinct: ["category"],
      select: { category: true },
      orderBy: { category: "asc" },
      take: 200,
    }),
  ]);
  return (
    <div className="space-y-5">
      <Link href={`/espaco/${slug}/m/compras`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500">
        <ArrowLeft className="h-4 w-4" /> Quadro de compras
      </Link>
      <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-100">Regras de compras</h1>
      <ConfigClient
        inicial={{
          exigeAprovacao: cfg.exigeAprovacao,
          autoAprovarAte: cfg.autoAprovarAte,
          aprovacoesNecessarias: cfg.aprovacoesNecessarias,
          toleranciaQtdPct: cfg.toleranciaQtdBps / 100,
          toleranciaValorPct: cfg.toleranciaValorBps / 100,
          bloquearDivergenciaQtd: cfg.bloquearDivergenciaQtd,
          bloquearDivergenciaValor: cfg.bloquearDivergenciaValor,
          cienciaAutomatica: cfg.cienciaAutomatica,
          entradaAntecipada: cfg.entradaAntecipada,
          centrosObrigatorios: cfg.centrosObrigatorios,
          categoriasObrigatorias: cfg.categoriasObrigatorias,
        }}
        aprovadores={aprovadores}
        centros={centros}
        categorias={categorias.map((c) => c.category)}
      />
    </div>
  );
}
