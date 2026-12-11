import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Clock, DollarSign, FileText, PackageSearch, ShieldAlert, Timer } from "lucide-react";
import { getDesempenhoFornecedor } from "@/lib/endurance/supplier-performance";
import { loadModule, DeniedModule, EmptyCard, KpiCard, brl } from "../../module-kit";

/** Página do fornecedor: relacionamento comercial e desempenho (D65). */
export default async function FornecedorPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { mod, session, denied } = await loadModule(slug, "fornecedores");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  const d = await getDesempenhoFornecedor(session.org, id);
  if (!d) notFound();
  const f = d.fornecedor;
  const i = d.indicadores;
  const box = "overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900";
  const th = "px-4 py-2 font-medium";
  return (
    <div className="space-y-5">
      <Link href={`/espaco/${slug}/m/fornecedores`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500">
        <ArrowLeft className="h-4 w-4" /> Fornecedores
      </Link>
      <div>
        <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-100">{f.name}</h1>
        <p className="text-xs text-slate-500">
          {f.razaoSocial && `${f.razaoSocial} · `}CNPJ {f.cnpj || "—"} · {[f.city, f.state].filter(Boolean).join("/") || "sem endereço"} · prazo {f.paymentTermDays} dias · {f.status}
        </p>
        <p className="text-xs text-slate-500">{[f.phone, f.email].filter(Boolean).join(" · ")}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <KpiCard icon={DollarSign} label="Volume comprado (notas conferidas)" value={brl(i.volumeComprado)} sub={`${i.notas} nota(s) · ${i.pedidos} pedido(s)`} from="from-brand-500" to="to-brand-600" />
        <KpiCard icon={Timer} label="Pontualidade" value={i.pontualidadePct === null ? "—" : `${i.pontualidadePct}%`} sub={`${i.entregasAvaliadas} entrega(s) com previsão`} from="from-emerald-500" to="to-emerald-600" />
        <KpiCard icon={Clock} label="Prazo médio de entrega" value={i.prazoMedioDias === null ? "—" : `${i.prazoMedioDias} dias`} sub="do envio do pedido ao recebimento" from="from-violet-500" to="to-violet-600" />
        <KpiCard icon={FileText} label="Pedidos em aberto" value={String(i.pedidosAbertos)} from="from-cyan-500" to="to-cyan-600" />
        <KpiCard icon={ShieldAlert} label="Notas com divergência" value={String(i.notasComDivergencia)} from="from-amber-500" to="to-amber-600" />
        <KpiCard icon={PackageSearch} label="A pagar" value={brl(i.aPagar)} from="from-rose-500" to="to-rose-600" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className={box}>
          <p className="px-4 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100">Pedidos</p>
          <table className="w-full text-sm"><thead><tr className="border-y border-slate-100 text-left text-xs uppercase text-slate-400 dark:border-ink-800"><th className={th}>Pedido</th><th className={th}>Status</th><th className={th}>Previsto</th><th className={`${th} text-right`}>Total</th></tr></thead>
            <tbody>{d.pedidos.length === 0 ? <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">Nenhum pedido.</td></tr> : d.pedidos.map((p) => (
              <tr key={p.id} className="border-b border-slate-100 last:border-0 dark:border-ink-800"><td className="px-4 py-2 font-medium">{p.codigo}</td><td className="px-4 py-2 text-slate-500">{p.status}</td><td className={`px-4 py-2 ${p.atrasado ? "text-red-500" : "text-slate-500"}`}>{p.previsto ?? "—"}{p.atrasado && " · atrasou"}</td><td className="px-4 py-2 text-right">{brl(p.total)}</td></tr>
            ))}</tbody></table>
        </div>
        <div className={box}>
          <p className="px-4 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100">Notas fiscais emitidas</p>
          <table className="w-full text-sm"><thead><tr className="border-y border-slate-100 text-left text-xs uppercase text-slate-400 dark:border-ink-800"><th className={th}>Nota</th><th className={th}>Emissão</th><th className={th}>Etapa</th><th className={`${th} text-right`}>Total</th></tr></thead>
            <tbody>{d.notas.length === 0 ? <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">Nenhuma nota.</td></tr> : d.notas.map((n) => (
              <tr key={n.id} className="border-b border-slate-100 last:border-0 dark:border-ink-800"><td className="px-4 py-2"><Link className="font-medium hover:text-brand-500" href={`/espaco/${slug}/m/compras/nota/${n.id}`}>{n.numero}</Link>{n.cancelada && <span className="ml-1 text-xs text-red-500">cancelada</span>}</td><td className="px-4 py-2 text-slate-500">{n.emissao}</td><td className="px-4 py-2 text-slate-500">{n.etapa}{n.divergencias > 0 && <span className="ml-1 text-amber-600">· {n.divergencias} div.</span>}</td><td className="px-4 py-2 text-right">{brl(n.total)}</td></tr>
            ))}</tbody></table>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className={box}>
          <p className="px-4 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100">Histórico de preços (notas conferidas)</p>
          <table className="w-full text-sm"><thead><tr className="border-y border-slate-100 text-left text-xs uppercase text-slate-400 dark:border-ink-800"><th className={th}>Produto</th><th className={`${th} text-right`}>Primeiro</th><th className={`${th} text-right`}>Último</th><th className={`${th} text-right`}>Variação</th></tr></thead>
            <tbody>{d.precos.length === 0 ? <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">Sem compras conferidas ainda.</td></tr> : d.precos.map((p) => (
              <tr key={p.productId} className="border-b border-slate-100 last:border-0 dark:border-ink-800" title={p.pontos.map((x) => `${x.data}: ${brl(x.valor)}`).join("\n")}><td className="px-4 py-2">{p.name}<span className="block text-[11px] text-slate-400">{p.compras} compra(s)</span></td><td className="px-4 py-2 text-right">{brl(p.primeiro)}</td><td className="px-4 py-2 text-right">{brl(p.ultimo)}</td><td className={`px-4 py-2 text-right font-medium ${p.variacaoPct > 0 ? "text-red-500" : p.variacaoPct < 0 ? "text-emerald-600" : "text-slate-500"}`}>{p.variacaoPct > 0 ? "+" : ""}{p.variacaoPct}%</td></tr>
            ))}</tbody></table>
        </div>
        <div className={box}>
          <p className="px-4 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100">Contas a pagar</p>
          <table className="w-full text-sm"><tbody>{d.titulos.length === 0 ? <tr><td className="px-4 py-6 text-center text-slate-400">Nenhum título.</td></tr> : d.titulos.map((t) => (
            <tr key={t.id} className="border-b border-slate-100 last:border-0 dark:border-ink-800"><td className="px-4 py-2">{t.descricao}{t.bloqueado && <span className="ml-1 text-xs text-red-500">bloqueado</span>}</td><td className="px-4 py-2 text-slate-500">{t.vencimento}</td><td className="px-4 py-2 text-slate-500">{t.status}</td><td className="px-4 py-2 text-right">{brl(t.valor)}</td></tr>
          ))}</tbody></table>
          <p className="border-t border-slate-100 px-4 py-3 text-sm font-semibold text-slate-800 dark:border-ink-800 dark:text-slate-100">Produtos fornecidos</p>
          <ul className="px-4 pb-3 text-sm text-slate-600 dark:text-slate-300">{d.produtos.length === 0 ? <li className="text-slate-400">Nenhum vínculo ainda.</li> : d.produtos.map((p) => <li key={p.productId}>{p.name} <span className="text-xs text-slate-400">cód. fornecedor {p.codigoFornecedor || "—"} · {brl(p.custo)}</span></li>)}</ul>
          {d.fornecedor.contatos.length > 0 && (<><p className="border-t border-slate-100 px-4 py-3 text-sm font-semibold text-slate-800 dark:border-ink-800 dark:text-slate-100">Contatos</p><ul className="px-4 pb-3 text-sm text-slate-600 dark:text-slate-300">{d.fornecedor.contatos.map((c, k) => <li key={k}>{c.name}{c.role && ` (${c.role})`} <span className="text-xs text-slate-400">{[c.phone, c.email].filter(Boolean).join(" · ")}</span></li>)}</ul></>)}
        </div>
      </div>
    </div>
  );
}
