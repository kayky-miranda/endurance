import ReposicaoClient from "./reposicao-client";
import { hasPermission } from "@/lib/endurance/permissions";
import { AlertTriangle, Boxes, Package, Store } from "lucide-react";
import { prisma } from "@/lib/db";
import { money } from "@/lib/endurance/money";
import { listLocations } from "@/lib/endurance/locations";
import { lotesVencendo } from "@/lib/endurance/stock-ledger";
import { parseSort, PRODUCT_SORT_FIELDS } from "@/lib/endurance/sorting";
import {
  getReplenishment,
} from "@/lib/endurance/replenishment";
import ProductsClient, { type Product } from "../products-client";
import StockAdvicePanel from "../stock-advice-panel";
import {
  loadModule,
  DeniedModule,
  ModuleHeader,
  StockStat,
} from "../module-kit";

// Controle de estoque — entradas, saídas e reposição inteligente.
const PAGE_SIZE = 100;

export default async function EstoquePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    q?: string;
    pagina?: string;
    ord?: string;
    dir?: string;
  }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const { mod, session, denied } = await loadModule(slug, "estoque");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;

  // Lista paginada no banco; KPIs por agregação (não carrega o catálogo todo).
  const q = (sp.q ?? "").trim();
  const page = Math.max(1, parseInt(sp.pagina ?? "1", 10) || 1);
  // Padrão do Estoque: menor saldo primeiro (o que precisa de atenção no topo).
  const sort = parseSort(sp, PRODUCT_SORT_FIELDS, {
    field: "stock",
    dir: "asc",
  });
  const where = {
    organizationId: session?.org ?? "",
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" as const } },
            { barcode: { contains: q } },
            { category: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };
  // Lista, contagem, totais, locais e reposição numa onda só (antes, locais e
  // reposição esperavam a lista terminar, e depois um ao outro).
  const [rows, total, agg, locations, vencendo, replen] = session
    ? await Promise.all([
        prisma.product.findMany({
          where,
          orderBy: { [sort.field]: sort.dir },
          take: PAGE_SIZE,
          skip: (page - 1) * PAGE_SIZE,
        }),
        prisma.product.count({ where }),
        prisma.product.aggregate({
          where: { organizationId: session.org },
          _count: true,
          _sum: { stock: true },
        }),
        listLocations(session.org),
        lotesVencendo(session.org, 30),
        getReplenishment(session.org),
      ])
    : [
        [],
        0,
        { _count: 0, _sum: { stock: 0 } },
        [],
        [],
        { items: [], totalCost: 0, needing: 0 },
      ];
  const products: Product[] = rows.map((p) => ({
    id: p.id,
    name: p.name,
    barcode: p.barcode,
    category: p.category,
    ncm: p.ncm,
    unit: p.unit,
    price: money(p.price),
    stock: p.stock,
    minStock: p.minStock,
  }));
  const unidades = agg._sum.stock ?? 0;
  const totalProdutos = agg._count;

  // Distribuição do estoque por local (só faz sentido com mais de um).
  const multiLocal = locations.filter((l) => l.active).length > 1;

  return (
    <div className="space-y-6">
      <ModuleHeader
        slug={slug}
        label={mod.label}
        description={mod.description}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <StockStat
          label="Produtos cadastrados"
          value={totalProdutos}
          icon={Package}
        />
        <StockStat label="Unidades em estoque" value={unidades} icon={Boxes} />
        <StockStat
          label="Itens a repor"
          value={replen.needing}
          icon={AlertTriangle}
          warn
        />
      </div>

      {multiLocal && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900">
          <p className="flex items-center gap-2 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100">
            <Store className="h-4 w-4 text-brand-500" /> Estoque por local
            <span className="font-normal text-slate-400">
              · o total acima é a soma de todos
            </span>
          </p>
          <div className="grid gap-px bg-slate-100 sm:grid-cols-2 lg:grid-cols-3 dark:bg-ink-800">
            {locations
              .filter((l) => l.active)
              .map((l) => (
                <div key={l.id} className="bg-white p-4 dark:bg-ink-900">
                  <p className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                    {l.name}
                    {l.isDefault && (
                      <span className="rounded-full bg-brand-500/10 px-1.5 py-0.5 text-[10px] font-medium text-brand-600 dark:text-brand-300">
                        padrão
                      </span>
                    )}
                  </p>
                  <p className="mt-1 text-lg font-bold tracking-tight text-slate-800 dark:text-slate-100">
                    {l.units}{" "}
                    <span className="text-xs font-normal text-slate-400">
                      un. · {l.skus} produto(s)
                    </span>
                  </p>
                </div>
              ))}
          </div>
        </div>
      )}

      <StockAdvicePanel />

      {vencendo.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-amber-500/30 bg-white shadow-sm dark:bg-ink-900">
          <p className="px-5 py-3 text-sm font-semibold text-amber-700 dark:text-amber-300">
            Validade próxima <span className="font-normal text-slate-400">· lotes que vencem em até 30 dias</span>
          </p>
          <table className="w-full text-sm">
            <tbody>
              {vencendo.map((l) => (
                <tr key={l.id} data-lote={l.lote} className="border-t border-slate-100 dark:border-ink-800">
                  <td className="px-5 py-2 font-medium text-slate-700 dark:text-slate-200">{l.produto}</td>
                  <td className="px-5 py-2 text-slate-500">lote {l.lote} · {l.local}</td>
                  <td className="px-5 py-2 text-slate-500">{l.qty} un.</td>
                  <td className={`px-5 py-2 font-medium ${l.dias < 0 ? "text-red-600" : l.dias <= 7 ? "text-orange-600" : "text-amber-600"}`}>
                    {l.dias < 0 ? `vencido há ${-l.dias} dia(s)` : l.dias === 0 ? "vence hoje" : `vence em ${l.dias} dia(s)`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ReposicaoClient
        slug={slug}
        items={replen.items}
        podeComprar={
          !!session &&
          hasPermission(session.role, session.permissions, "purchasing.manage")
        }
      />

      <ProductsClient
        products={products}
        showAdd={false}
        pager={{ total, page, pageSize: PAGE_SIZE, q, sort }}
      />
    </div>
  );
}


