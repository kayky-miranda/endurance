import { ShoppingCart, Truck, PackageCheck, DollarSign } from "lucide-react";
import {
  listPurchaseOrders,
  listOrderableQuotations,
} from "@/lib/endurance/purchase-orders";
import { prisma } from "@/lib/db";
import { parsePage } from "@/lib/endurance/pagination";
import PurchaseOrdersClient from "../purchase-orders-client";
import NovoPedidoDireto from "./novo-pedido";
import { getPurchasingOverview } from "@/lib/endurance/purchasing";
import { listLocations } from "@/lib/endurance/locations";
import { hasPermission } from "@/lib/endurance/permissions";
import {
  loadModule,
  DeniedModule,
  ModuleHeader,
  EmptyCard,
  KpiCard,
  brl,
} from "../module-kit";

// Pedidos de compra: gerados da cotação vencedora; ciclo aberto→…→recebido.
export default async function PedidosCompraPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ status?: string; pagina?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const { mod, session, denied } = await loadModule(slug, "pedidos_compra");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) {
    return (
      <div className="space-y-6">
        <ModuleHeader
          slug={slug}
          label={mod.label}
          description={mod.description}
        />
        <EmptyCard>Sessão expirada.</EmptyCard>
      </div>
    );
  }

  // Pedido DIRETO (sem solicitação/cotação) — D65. O formulário existia em
  // purchasing-client.tsx, mas nenhuma página o usava: só dava para criar
  // pedido a partir de uma cotação vencedora.
  const podeCriar = hasPermission(session.role, session.permissions, "purchasing.manage");
  const [data, orderable, overview, locations, costCenters] = await Promise.all([
    listPurchaseOrders(session.org, {
      status: sp.status,
      page: parsePage(sp.pagina),
    }),
    listOrderableQuotations(session.org),
    podeCriar ? getPurchasingOverview(session.org) : Promise.resolve(null),
    podeCriar ? listLocations(session.org) : Promise.resolve([]),
    podeCriar
      ? prisma.costCenter.findMany({
          where: { organizationId: session.org, active: true },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        })
      : Promise.resolve([]),
  ]);

  return (
    <div className="space-y-6">
      <ModuleHeader
        slug={slug}
        label={mod.label}
        description={mod.description}
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          icon={ShoppingCart}
          label="Abertos"
          value={String(data.kpis.abertos)}
          from="from-slate-500"
          to="to-slate-600"
        />
        <KpiCard
          icon={Truck}
          label="Em andamento"
          value={String(data.kpis.emAndamento)}
          from="from-sky-500"
          to="to-sky-600"
        />
        <KpiCard
          icon={PackageCheck}
          label="Recebidos"
          value={String(data.kpis.recebidos)}
          from="from-emerald-500"
          to="to-emerald-600"
        />
        <KpiCard
          icon={DollarSign}
          label="Valor em aberto"
          value={brl(data.kpis.valorAberto)}
          from="from-brand-500"
          to="to-brand-600"
        />
      </div>

      {overview && overview.suppliers.length > 0 && (
        <NovoPedidoDireto
          suppliers={overview.suppliers}
          products={overview.products}
          suggestion={overview.suggestion}
          costCenters={costCenters}
          locations={locations.map((l) => ({ id: l.id, name: l.name }))}
        />
      )}
      <PurchaseOrdersClient
        slug={slug}
        rows={data.rows}
        meta={data.meta}
        status={sp.status ?? ""}
        orderable={orderable}
      />
    </div>
  );
}
