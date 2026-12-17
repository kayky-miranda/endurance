import Link from "next/link";
import { BadgeCheck, BarChart3, FileSignature, Hourglass, Plus, Table2, ThumbsDown, TrendingUp, Wallet } from "lucide-react";
import { sessionHasPermission } from "@/lib/auth";
import { QUOTE_LABEL, QUOTE_STATUSES } from "@/lib/endurance/quote-rules";
import { indicadoresOrcamento, listarOrcamentos, vendedoresComerciais } from "@/lib/endurance/sales-quotes";
import { parsePage } from "@/lib/endurance/pagination";
import { parseSort } from "@/lib/endurance/sorting";
import { loadModule, DeniedModule, ModuleHeader, EmptyCard, KpiCard, RankList } from "../module-kit";
import Pager from "../pager";
import FilterBar from "../filter-bar";
import { SortableTh } from "../sortable-header";
import { SalesQuotesChart } from "../charts-lazy";
import { StatusPill, StatusTabs, brl, btnPri, card, diaBr } from "../comercial-ui";

type SP = Partial<Record<"q" | "status" | "de" | "ate" | "vendedor" | "ord" | "dir" | "pagina" | "vista", string>>;

/** Orçamentos a clientes (D71): lista e indicadores. */
export default async function OrcamentosPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const { mod, session, denied } = await loadModule(slug, "orcamentos");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;

  const ator = { org: session.org, sub: session.sub, name: session.name, veTudo: sessionHasPermission(session, "sales.view_all") };
  const base = `/espaco/${slug}/m/orcamentos`;
  const painel = sp.vista === "painel";
  const sort = parseSort(sp, ["number", "customerName", "issuedAt", "validUntil", "total"], { field: "issuedAt", dir: "desc" });
  const filtros = { q: sp.q, status: sp.status, de: sp.de, ate: sp.ate, vendedor: sp.vendedor, ord: sort.field, dir: sort.dir, pagina: parsePage(sp.pagina) };
  const [vendedores, lista, ind] = await Promise.all([
    vendedoresComerciais(ator),
    painel ? null : listarOrcamentos(ator, filtros),
    painel ? indicadoresOrcamento(ator, filtros) : null,
  ]);
  const comVista = (v: string) => {
    const p = new URLSearchParams(Object.entries(sp).filter(([k, x]) => x && !["vista", "pagina", "status"].includes(k)) as [string, string][]);
    if (v) p.set("vista", v);
    return `${base}${p.size ? `?${p}` : ""}`;
  };

  return (
    <div className="space-y-5">
      <ModuleHeader
        slug={slug}
        label={mod.label}
        description={mod.description}
        action={<Link href={`${base}/novo`} className={btnPri}><Plus className="h-4 w-4" /> Novo orçamento</Link>}
      />
      <div role="tablist" aria-label="Visualização" className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-ink-700 dark:bg-ink-900">
        {([["", "Lista", Table2], ["painel", "Painel", BarChart3]] as const).map(([v, l, Icon]) => (
          <Link key={l} role="tab" aria-selected={painel === (v === "painel")} href={comVista(v)} className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition ${painel === (v === "painel") ? "bg-brand-500 font-medium text-ink-950" : "text-slate-600 hover:text-brand-500 dark:text-slate-300"}`}>
            <Icon className="h-4 w-4" /> {l}
          </Link>
        ))}
      </div>
      <FilterBar
        placeholder="Número, cliente, CPF/CNPJ ou item"
        fields={[
          { name: "de", label: "Emitido de", type: "date" },
          { name: "ate", label: "Emitido até", type: "date" },
          ...(vendedores.length > 1 ? [{ name: "vendedor", label: "Responsável", type: "select" as const, options: vendedores.map((v) => ({ value: v.id, label: v.name })) }] : []),
        ]}
      />

      {lista && (
        <>
          <StatusTabs
            base={base}
            params={sp}
            atual={sp.status ?? ""}
            abas={[
              { id: "", label: "Todos", n: Object.values(lista.porStatus).reduce((a, n) => a + n, 0) },
              ...QUOTE_STATUSES.map((s) => ({ id: s, label: QUOTE_LABEL[s], n: lista.porStatus[s] })),
            ]}
          />
          <div className={`${card} overflow-hidden`}>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-left text-xs text-slate-400 dark:border-ink-800">
                    <SortableTh field="number" label="Número" sort={sort} />
                    <SortableTh field="customerName" label="Cliente" sort={sort} />
                    <th className="px-5 py-2.5 font-medium uppercase tracking-wider">Situação</th>
                    <SortableTh field="issuedAt" label="Emissão" sort={sort} className="max-md:hidden" />
                    <SortableTh field="validUntil" label="Validade" sort={sort} className="max-md:hidden" />
                    <th className="px-5 py-2.5 font-medium uppercase tracking-wider max-lg:hidden">Responsável</th>
                    <SortableTh field="total" label="Total" sort={sort} align="right" />
                  </tr>
                </thead>
                <tbody>
                  {lista.rows.length === 0 && (
                    <tr><td colSpan={7} className="px-5 py-14 text-center text-slate-400">
                      <FileSignature className="mx-auto mb-2 h-8 w-8 opacity-50" />
                      {Object.keys(sp).length ? "Nenhum orçamento com estes filtros." : "Nenhum orçamento ainda. Crie o primeiro."}
                    </td></tr>
                  )}
                  {lista.rows.map((r) => (
                    <tr key={r.id} data-orcamento={r.number} className="border-b border-slate-100 transition last:border-0 hover:bg-slate-50 dark:border-ink-800 dark:hover:bg-ink-800/40">
                      <td className="whitespace-nowrap px-5 py-3"><Link href={`${base}/${r.id}`} className="font-semibold text-slate-800 hover:text-brand-600 dark:text-slate-100">{r.number}</Link></td>
                      <td className="px-5 py-3 text-slate-700 dark:text-slate-200">{r.cliente}<span className="block text-xs text-slate-400">{r.doc || `${r.itens} ${r.itens === 1 ? "item" : "itens"}`}</span></td>
                      <td className="px-5 py-3"><StatusPill status={r.status} />{r.pedido && <Link href={`/espaco/${slug}/m/pedidos_venda/${r.pedido.id}`} className="mt-1 block text-xs text-brand-600 hover:underline">{r.pedido.number}</Link>}</td>
                      <td className="px-5 py-3 text-slate-500 max-md:hidden">{diaBr(r.emissao)}</td>
                      <td className="px-5 py-3 text-slate-500 max-md:hidden">{diaBr(r.validade)}</td>
                      <td className="px-5 py-3 text-slate-500 max-lg:hidden">{r.vendedor}</td>
                      <td className="whitespace-nowrap px-5 py-3 text-right font-semibold text-slate-800 dark:text-slate-100">{brl(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <Pager param="pagina" meta={lista.meta} />
        </>
      )}

      {ind && (
        <div className="space-y-5" data-painel>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <KpiCard icon={FileSignature} label="Orçamentos emitidos" value={String(ind.emitidos)} sub={`${brl(ind.valorOrcado)} orçados`} from="from-cyan-500" />
            <KpiCard icon={Hourglass} label="Aguardando o cliente" value={String(ind.aguardando)} sub={`${brl(ind.valorAguardando)} em aberto`} from="from-amber-500" />
            <KpiCard icon={TrendingUp} label="Taxa de conversão" value={`${ind.taxaConversao.toLocaleString("pt-BR")}%`} sub={`${ind.convertidos} de ${ind.emitidos} viraram pedido`} from="from-violet-500" />
            <KpiCard icon={Wallet} label="Valor convertido em pedidos" value={brl(ind.valorConvertido)} sub="sem contar pedidos cancelados" from="from-emerald-500" />
            <KpiCard icon={BadgeCheck} label="Aprovados" value={String(ind.aprovados)} sub="inclui os já convertidos" from="from-emerald-500" />
            <KpiCard icon={ThumbsDown} label="Recusados" value={String(ind.recusados)} from="from-rose-500" />
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className={`${card} p-5 lg:col-span-2`}>
              <h2 className="mb-3 text-sm font-semibold text-slate-800 dark:text-slate-100">Orçado e convertido, últimos 6 meses</h2>
              <SalesQuotesChart data={ind.serie} />
            </div>
            <RankList
              title="Desempenho por responsável"
              rows={ind.vendedores.map((v) => ({ label: v.nome, meta: `${v.convertidos}/${v.emitidos}`, value: brl(v.valor) }))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
