import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { sessionHasPermission } from "@/lib/auth";
import { diaBrasilia } from "@/lib/endurance/quote-rules";
import { detalhePedidoVenda } from "@/lib/endurance/sales-orders";
import { loadModule, DeniedModule, EmptyCard } from "../../module-kit";
import { Historico, StatusPill, TabelaItens, brl, card, diaBr, quandoBr } from "../../comercial-ui";
import Faturar from "./faturar";

export default async function PedidoVendaPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { mod, session, denied } = await loadModule(slug, "pedidos_venda");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  const o = await detalhePedidoVenda(
    { org: session.org, sub: session.sub, name: session.name, veTudo: sessionHasPermission(session, "sales.view_all") },
    id,
  );
  if (!o) notFound();
  const linha = (t: string, v: string) =>
    v && (
      <div>
        <dt className="text-xs text-slate-400">{t}</dt>
        <dd className="whitespace-pre-line text-sm text-slate-700 dark:text-slate-200">{v}</dd>
      </div>
    );
  return (
    <div className="space-y-5">
      <Link href={`/espaco/${slug}/m/pedidos_venda`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500">
        <ArrowLeft className="h-4 w-4" /> Pedidos de venda
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight">{o.number}</h1>
            <StatusPill status={o.status} />
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Criado em {diaBr(o.criado)} · {o.vendedor}
            {o.orcamento && <> · do orçamento <Link className="text-brand-600 hover:underline" href={`/espaco/${slug}/m/orcamentos/${o.orcamento.id}`}>{o.orcamento.number}</Link></>}
            {o.faturado && <> · faturado em {quandoBr(o.faturado)}</>}
          </p>
        </div>
        <p className="text-3xl font-bold tracking-tight">{brl(o.total)}</p>
      </div>
      {o.status === "faturado" && o.saleId && (
        <p className="rounded-xl bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          Venda registrada. <Link className="font-medium underline" href={`/espaco/${slug}/recibo/${o.saleId}`}>Abrir recibo</Link>. Para desfazer, cancele a venda no histórico do caixa: o pedido volta a ficar aberto.
        </p>
      )}
      {o.status === "cancelado" && <p className="rounded-xl bg-slate-500/10 px-4 py-3 text-sm text-slate-600 dark:text-slate-300">Cancelado: {o.motivo}</p>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
          <section className={`${card} overflow-hidden`}>
            <h2 className="px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100">Itens</h2>
            <TabelaItens itens={o.status === "aberto" ? o.itens : o.itens.map(({ estoque: _e, ...i }) => i)} />
            <dl className="ml-auto max-w-xs space-y-1 px-5 py-4 text-sm text-slate-600 dark:text-slate-300">
              <div className="flex justify-between"><dt>Subtotal</dt><dd>{brl(o.subtotal)}</dd></div>
              {o.desconto > 0 && <div className="flex justify-between"><dt>Descontos</dt><dd>− {brl(o.desconto)}</dd></div>}
              <div className="flex justify-between border-t border-slate-100 pt-2 text-base font-bold text-slate-900 dark:border-ink-800 dark:text-white"><dt>Total</dt><dd>{brl(o.total)}</dd></div>
            </dl>
          </section>
          <Historico itens={o.historico} />
        </div>
        <div className="space-y-5">
          {o.status === "aberto" && (
            <Faturar
              slug={slug}
              id={o.id}
              total={o.total}
              parcelas={o.parcelas}
              hoje={diaBrasilia(new Date())}
              podeFaturar={sessionHasPermission(session, "pdv.sell")}
            />
          )}
          <aside className={`${card} space-y-4 p-5`}>
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Cliente e condições</h2>
            <dl className="space-y-3">
              {linha("Cliente", [o.cliente.nome, o.cliente.doc].filter(Boolean).join("\n"))}
              {linha("Contato", [o.cliente.fone, o.cliente.email].filter(Boolean).join("\n"))}
              {linha("Pagamento combinado", o.paymentTerm)}
              {linha("Entrega", o.deliveryTerm)}
              {linha("Observações", o.note)}
            </dl>
          </aside>
        </div>
      </div>
    </div>
  );
}
