import Link from "next/link";
import { Handshake } from "lucide-react";
import { sessionHasPermission } from "@/lib/auth";
import { ORDER_LABEL, listarPedidosVenda } from "@/lib/endurance/sales-orders";
import { vendedoresComerciais } from "@/lib/endurance/sales-quotes";
import { parsePage } from "@/lib/endurance/pagination";
import { parseSort } from "@/lib/endurance/sorting";
import { loadModule, DeniedModule, ModuleHeader, EmptyCard } from "../module-kit";
import Pager from "../pager";
import FilterBar from "../filter-bar";
import { SortableTh } from "../sortable-header";
import { StatusPill, StatusTabs, brl, card, diaBr } from "../comercial-ui";

type SP = Partial<Record<"q" | "status" | "de" | "ate" | "vendedor" | "ord" | "dir" | "pagina", string>>;

/** Pedidos de venda (D71): nascem de orçamento aprovado e são faturados aqui. */
export default async function PedidosVendaPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const { mod, session, denied } = await loadModule(slug, "pedidos_venda");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  const ator = { org: session.org, sub: session.sub, name: session.name, veTudo: sessionHasPermission(session, "sales.view_all") };
  const base = `/espaco/${slug}/m/pedidos_venda`;
  const sort = parseSort(sp, ["number", "customerName", "createdAt", "total"], { field: "createdAt", dir: "desc" });
  const [lista, vendedores] = await Promise.all([
    listarPedidosVenda(ator, { ...sp, ord: sort.field, dir: sort.dir, pagina: parsePage(sp.pagina) }),
    vendedoresComerciais(ator),
  ]);
  return (
    <div className="space-y-5">
      <ModuleHeader slug={slug} label={mod.label} description={mod.description} />
      <FilterBar
        placeholder="Pedido, orçamento, cliente ou CPF/CNPJ"
        fields={[
          { name: "de", label: "Criado de", type: "date" },
          { name: "ate", label: "Criado até", type: "date" },
          ...(vendedores.length > 1 ? [{ name: "vendedor", label: "Responsável", type: "select" as const, options: vendedores.map((v) => ({ value: v.id, label: v.name })) }] : []),
        ]}
      />
      <StatusTabs
        base={base}
        params={sp}
        atual={sp.status ?? ""}
        abas={[
          { id: "", label: "Todos", n: Object.values(lista.porStatus).reduce((a, x) => a + x.n, 0) },
          ...Object.entries(ORDER_LABEL).map(([id, label]) => ({ id, label: `${label}${lista.porStatus[id].n ? ` · ${brl(lista.porStatus[id].valor)}` : ""}`, n: lista.porStatus[id].n })),
        ]}
      />
      <div className={`${card} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-left text-xs text-slate-400 dark:border-ink-800">
                <SortableTh field="number" label="Pedido" sort={sort} />
                <SortableTh field="customerName" label="Cliente" sort={sort} />
                <th className="px-5 py-2.5 font-medium uppercase tracking-wider">Situação</th>
                <SortableTh field="createdAt" label="Criado" sort={sort} className="max-md:hidden" />
                <th className="px-5 py-2.5 font-medium uppercase tracking-wider max-lg:hidden">Responsável</th>
                <SortableTh field="total" label="Total" sort={sort} align="right" />
              </tr>
            </thead>
            <tbody>
              {lista.rows.length === 0 && (
                <tr><td colSpan={6} className="px-5 py-14 text-center text-slate-400">
                  <Handshake className="mx-auto mb-2 h-8 w-8 opacity-50" />
                  Nenhum pedido. Ele é criado ao converter um{" "}
                  <Link href={`/espaco/${slug}/m/orcamentos?status=aprovado`} className="text-brand-600 underline">orçamento aprovado</Link>.
                </td></tr>
              )}
              {lista.rows.map((o) => (
                <tr key={o.id} data-pedido={o.number} className="border-b border-slate-100 transition last:border-0 hover:bg-slate-50 dark:border-ink-800 dark:hover:bg-ink-800/40">
                  <td className="whitespace-nowrap px-5 py-3">
                    <Link href={`${base}/${o.id}`} className="font-semibold text-slate-800 hover:text-brand-600 dark:text-slate-100">{o.number}</Link>
                    {o.orcamento && <span className="block text-xs text-slate-400">de {o.orcamento.number}</span>}
                  </td>
                  <td className="px-5 py-3 text-slate-700 dark:text-slate-200">{o.cliente}<span className="block text-xs text-slate-400">{o.doc}</span></td>
                  <td className="px-5 py-3"><StatusPill status={o.status} /></td>
                  <td className="px-5 py-3 text-slate-500 max-md:hidden">{diaBr(o.criado)}</td>
                  <td className="px-5 py-3 text-slate-500 max-lg:hidden">{o.vendedor}</td>
                  <td className="whitespace-nowrap px-5 py-3 text-right font-semibold text-slate-800 dark:text-slate-100">{brl(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <Pager param="pagina" meta={lista.meta} />
    </div>
  );
}
