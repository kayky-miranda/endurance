import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { sessionHasPermission } from "@/lib/auth";
import { detalheOrcamento } from "@/lib/endurance/sales-quotes";
import { loadModule, DeniedModule, EmptyCard } from "../../module-kit";
import { Historico, StatusPill, TabelaItens, brl, card, diaBr } from "../../comercial-ui";
import AcoesOrcamento from "./acoes";

export default async function OrcamentoPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { mod, session, denied } = await loadModule(slug, "orcamentos");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  const q = await detalheOrcamento(
    { org: session.org, sub: session.sub, name: session.name, veTudo: sessionHasPermission(session, "sales.view_all") },
    id,
  );
  if (!q) notFound();
  const linha = (t: string, v: string) =>
    v && (
      <div>
        <dt className="text-xs text-slate-400">{t}</dt>
        <dd className="whitespace-pre-line text-sm text-slate-700 dark:text-slate-200">{v}</dd>
      </div>
    );
  return (
    <div className="space-y-5">
      <Link href={`/espaco/${slug}/m/orcamentos`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500">
        <ArrowLeft className="h-4 w-4" /> Orçamentos
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight">{q.number}</h1>
            <StatusPill status={q.status} />
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Emitido em {diaBr(q.emissao)} · válido até {diaBr(q.validade)} · {q.vendedor}
          </p>
        </div>
        <p className="text-3xl font-bold tracking-tight">{brl(q.total)}</p>
      </div>

      <AcoesOrcamento slug={slug} q={{ id: q.id, number: q.number, status: q.status, acoes: q.acoes, pedido: q.pedido, shareToken: q.shareToken, cliente: q.cliente, total: q.total, validade: q.validade }} />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-5">
          <section className={`${card} overflow-hidden`}>
            <h2 className="px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100">Itens</h2>
            <TabelaItens itens={q.itens} />
            <dl className="ml-auto max-w-xs space-y-1 px-5 py-4 text-sm text-slate-600 dark:text-slate-300">
              <div className="flex justify-between"><dt>Subtotal</dt><dd>{brl(q.subtotal)}</dd></div>
              {q.descontoItens > 0 && <div className="flex justify-between"><dt>Desconto nos itens</dt><dd>− {brl(q.descontoItens)}</dd></div>}
              {q.desconto > 0 && <div className="flex justify-between"><dt>Desconto geral{q.discountType === "percentual" ? ` (${q.discountInput.toLocaleString("pt-BR")}%)` : ""}</dt><dd>− {brl(q.desconto)}</dd></div>}
              <div className="flex justify-between border-t border-slate-100 pt-2 text-base font-bold text-slate-900 dark:border-ink-800 dark:text-white"><dt>Total</dt><dd>{brl(q.total)}</dd></div>
              {q.impostos > 0 && <p className="text-right text-xs text-slate-400">impostos já incluídos: {brl(q.impostos)}</p>}
            </dl>
          </section>
          <Historico itens={q.historico} />
        </div>
        <aside className={`${card} space-y-4 self-start p-5`}>
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Cliente e condições</h2>
          <dl className="space-y-3">
            {linha("Cliente", [q.cliente.nome, q.cliente.doc].filter(Boolean).join("\n"))}
            {linha("Contato", [q.cliente.fone, q.cliente.email].filter(Boolean).join("\n"))}
            {linha("Pagamento", q.paymentTerm)}
            {linha("Entrega", q.deliveryTerm)}
            {linha("Observações", q.note)}
            {linha("Motivo da recusa", q.status === "recusado" ? q.motivoRecusa : "")}
          </dl>
        </aside>
      </div>
    </div>
  );
}
