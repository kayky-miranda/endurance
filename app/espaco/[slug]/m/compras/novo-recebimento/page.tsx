import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { prisma } from "@/lib/db";
import { money } from "@/lib/endurance/money";
import { hasPermission } from "@/lib/endurance/permissions";
import { loadModule, DeniedModule, EmptyCard } from "../../module-kit";
import NovoRecebimento from "./novo-client";

/** Entrada de nota pela chave (leitor ou câmera) ou lançada à mão (D70). */
export default async function NovoRecebimentoPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { mod, session, denied } = await loadModule(slug, "compras");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  if (!hasPermission(session.role, session.permissions, "purchasing.manage"))
    return <EmptyCard>Seu perfil não registra recebimentos.</EmptyCard>;
  const org = session.org;
  const [fornecedores, produtos, centros] = await Promise.all([
    prisma.supplier.findMany({
      where: { organizationId: org },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
      take: 1000,
    }),
    prisma.product.findMany({
      where: { organizationId: org },
      select: { id: true, name: true, sku: true, barcode: true, cost: true },
      orderBy: { name: "asc" },
      take: 2000,
    }),
    prisma.costCenter.findMany({
      where: { organizationId: org, active: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return (
    <div className="space-y-5">
      <Link
        href={`/espaco/${slug}/m/compras`}
        className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500"
      >
        <ArrowLeft className="h-4 w-4" /> Quadro de compras
      </Link>
      <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-100">Novo recebimento</h1>
      <NovoRecebimento
        slug={slug}
        fornecedores={fornecedores}
        centros={centros}
        produtos={produtos.map((p) => ({
          id: p.id,
          name: p.name,
          sku: p.sku,
          barcode: p.barcode,
          cost: money(p.cost),
        }))}
      />
    </div>
  );
}
