import Link from "next/link";
import { QUOTE_LABEL, type QuoteStatus } from "@/lib/endurance/quote-rules";

/** Peças visuais do Comercial (D71), sem estado: servem a servidor e cliente. */

export const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const diaBr = (iso: string) =>
  new Date(iso.length === 10 ? `${iso}T12:00:00-03:00` : iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
export const quandoBr = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });

export const card =
  "rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900";
export const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:border-brand-500 hover:text-brand-600 disabled:pointer-events-none disabled:opacity-50 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-200";
export const btnPri =
  "inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-500 px-4 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-400 disabled:pointer-events-none disabled:opacity-50";
export const inputCls =
  "mt-1 block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-brand-500 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100";
export const labelCls = "text-xs font-medium text-slate-500 dark:text-slate-400";

const COR: Record<string, string> = {
  rascunho: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
  enviado: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  aguardando: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  aprovado: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  recusado: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
  expirado: "bg-orange-500/10 text-orange-700 dark:text-orange-300",
  convertido: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  cancelado: "bg-slate-500/10 text-slate-500 line-through",
  aberto: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  faturado: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
};
const ROTULO: Record<string, string> = { ...QUOTE_LABEL, aberto: "Aberto", faturado: "Faturado" };

export function StatusPill({ status }: { status: QuoteStatus | string }) {
  return (
    <span data-status={status} className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${COR[status] ?? COR.rascunho}`}>
      {ROTULO[status] ?? status}
    </span>
  );
}

/** Abas por situação com contagem; "Todos" limpa o filtro. */
export function StatusTabs({
  base,
  params,
  atual,
  abas,
}: {
  base: string;
  params: Record<string, string | undefined>;
  atual: string;
  abas: { id: string; label: string; n: number }[];
}) {
  const href = (id: string) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v && k !== "status" && k !== "pagina") p.set(k, v);
    if (id) p.set("status", id);
    return `${base}${p.size ? `?${p}` : ""}`;
  };
  return (
    <nav aria-label="Situação" className="flex flex-wrap gap-1.5">
      {abas.map((a) => (
        <Link
          key={a.id}
          href={href(a.id)}
          scroll={false}
          aria-current={atual === a.id ? "page" : undefined}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${atual === a.id ? "border-brand-500 bg-brand-500 text-ink-950" : "border-slate-200 bg-white text-slate-600 hover:border-brand-500 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-300"}`}
        >
          {a.label}
          <span className={atual === a.id ? "opacity-80" : "text-slate-400"}>{a.n}</span>
        </Link>
      ))}
    </nav>
  );
}

export function Historico({ itens }: { itens: { acao: string; detalhe: string; por: string; em: string }[] }) {
  return (
    <section className={`${card} p-5`} aria-label="Histórico">
      <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Histórico</h2>
      <ol className="mt-3 space-y-3">
        {itens.map((h, k) => (
          <li key={k} className="relative border-l-2 border-slate-200 pl-3 text-sm dark:border-ink-700">
            <p className="text-slate-700 dark:text-slate-200">{h.detalhe || h.acao}</p>
            <p className="text-xs text-slate-400">{quandoBr(h.em)} · {h.por}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function TabelaItens({
  itens,
}: {
  itens: { code: string; name: string; unit: string; quantity: number; unitPrice: number; discount: number; total: number; estoque?: number | null }[];
}) {
  const comEstoque = itens.some((i) => i.estoque !== undefined);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-y border-slate-100 text-left text-xs uppercase tracking-wider text-slate-400 dark:border-ink-800">
            <th className="px-5 py-2 font-medium">Item</th>
            <th className="px-3 py-2 text-right font-medium">Qtd.</th>
            {comEstoque && <th className="px-3 py-2 text-right font-medium">Estoque</th>}
            <th className="px-3 py-2 text-right font-medium">Unitário</th>
            <th className="px-3 py-2 text-right font-medium">Desconto</th>
            <th className="px-5 py-2 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {itens.map((i, k) => (
            <tr key={k} className="border-b border-slate-100 last:border-0 dark:border-ink-800">
              <td className="px-5 py-2.5 text-slate-700 dark:text-slate-200">
                {i.name}
                {i.code && <span className="block text-xs text-slate-400">cód. {i.code}</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-600 dark:text-slate-300">{i.quantity} {i.unit}</td>
              {comEstoque && (
                <td className={`px-3 py-2.5 text-right ${typeof i.estoque === "number" && i.estoque < i.quantity ? "font-semibold text-red-600" : "text-slate-500"}`}>
                  {typeof i.estoque === "number" ? i.estoque : "—"}
                </td>
              )}
              <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-600 dark:text-slate-300">{brl(i.unitPrice)}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-500">{i.discount > 0 ? `− ${brl(i.discount)}` : "—"}</td>
              <td className="whitespace-nowrap px-5 py-2.5 text-right font-medium text-slate-800 dark:text-slate-100">{brl(i.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
