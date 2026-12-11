"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, ShoppingCart } from "lucide-react";
import type { ReplenItem } from "@/lib/endurance/replenishment";
import { gerarComprasReposicaoAction } from "../compras-actions";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const STYLE: Record<string, { label: string; cls: string }> = {
  rompido: { label: "Rompido", cls: "bg-red-500/15 text-red-600 dark:text-red-400" },
  critico: { label: "Crítico", cls: "bg-orange-500/15 text-orange-600 dark:text-orange-400" },
  atencao: { label: "Atenção", cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  ok: { label: "OK", cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
};

/**
 * Reposição inteligente com compra em um clique (D65/F8): escolhe os itens,
 * ajusta a quantidade e gera um pedido por fornecedor preferido + uma
 * solicitação com o que não tem fornecedor. Os pedidos nascem em rascunho.
 */
export default function ReposicaoClient({
  slug,
  items,
  podeComprar,
}: {
  slug: string;
  items: ReplenItem[];
  podeComprar: boolean;
}) {
  const [sel, setSel] = useState<Record<string, boolean>>(() => Object.fromEntries(items.map((i) => [i.id, true])));
  const [qtd, setQtd] = useState<Record<string, string>>(() => Object.fromEntries(items.map((i) => [i.id, String(i.suggestedQty)])));
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Awaited<ReturnType<typeof gerarComprasReposicaoAction>> | null>(null);

  if (items.length === 0)
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-500 shadow-sm dark:border-ink-700 dark:bg-ink-900 dark:text-slate-400">
        Nenhuma reposição necessária no momento — estoque dentro da cobertura e acima do mínimo.
      </div>
    );

  const escolhidos = items.filter((i) => sel[i.id] && (parseInt(qtd[i.id] ?? "0", 10) || 0) > 0);
  const total = escolhidos.reduce((a, i) => a + (parseInt(qtd[i.id], 10) || 0) * i.unitCost, 0);

  async function gerar() {
    setBusy(true);
    setRes(null);
    const r = await gerarComprasReposicaoAction(
      escolhidos.map((i) => ({ productId: i.id, qty: parseInt(qtd[i.id], 10) || 0 })),
    ).catch(() => ({ ok: false as const, error: "Sem resposta do servidor." }));
    setBusy(false);
    setRes(r as typeof res);
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
          Reposição inteligente
          <span className="ml-2 font-normal text-slate-400">demanda de 14 dias + estoque mínimo</span>
        </p>
        <div className="flex items-center gap-3">
          <span className="text-sm text-slate-500 dark:text-slate-400">
            Selecionado: <strong className="text-slate-700 dark:text-slate-200">{brl(total)}</strong>
          </span>
          {podeComprar && (
            <button
              type="button"
              onClick={gerar}
              disabled={busy || escolhidos.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShoppingCart className="h-4 w-4" />}
              Gerar pedidos de compra
            </button>
          )}
        </div>
      </div>
      {res && (
        <div role={res.ok ? "status" : "alert"} className={`mx-5 mb-3 rounded-xl px-4 py-3 text-sm ${res.ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-red-500/10 text-red-600"}`}>
          {!res.ok ? (
            res.error
          ) : (
            <>
              <p className="flex items-center gap-1.5 font-semibold"><CheckCircle2 className="h-4 w-4" /> Compras geradas</p>
              {"pedidos" in res && res.pedidos.map((p) => (
                <p key={p.id}>
                  Pedido PC-{p.id.slice(-6).toUpperCase()} · {p.fornecedor} · {brl(p.total)}
                  {p.estado === "pendente" ? " · aguardando aprovação" : " · em rascunho, pronto para enviar"}
                </p>
              ))}
              {"solicitacao" in res && res.solicitacao && <p>Solicitação com {res.solicitacao.itens} produto(s) sem fornecedor vinculado.</p>}
              <Link href={`/espaco/${slug}/m/compras`} className="mt-1 inline-block underline">Abrir o quadro de compras</Link>
            </>
          )}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-y border-slate-100 text-left text-xs uppercase tracking-wider text-slate-400 dark:border-ink-800">
              {podeComprar && <th className="px-4 py-2.5"><span className="sr-only">Selecionar</span></th>}
              <th className="px-4 py-2.5 font-medium">Produto</th>
              <th className="px-4 py-2.5 font-medium">Estoque / mín.</th>
              <th className="px-4 py-2.5 font-medium">Venda/dia</th>
              <th className="px-4 py-2.5 font-medium">Acaba em</th>
              <th className="px-4 py-2.5 font-medium">Comprar</th>
              <th className="px-4 py-2.5 font-medium">Fornecedor</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {items.map((a) => {
              const st = STYLE[a.level] ?? STYLE.ok;
              return (
                <tr key={a.id} data-reposicao={a.name} className="border-b border-slate-100 last:border-0 dark:border-ink-800">
                  {podeComprar && (
                    <td className="px-4 py-2.5">
                      <input type="checkbox" aria-label={`Comprar ${a.name}`} checked={Boolean(sel[a.id])} onChange={(e) => setSel((s) => ({ ...s, [a.id]: e.target.checked }))} />
                    </td>
                  )}
                  <td className="px-4 py-2.5 font-medium text-slate-700 dark:text-slate-200">{a.name}</td>
                  <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{a.stock}{a.minStock > 0 && <span className="text-slate-400"> / {a.minStock}</span>}</td>
                  <td className="px-4 py-2.5 text-slate-500">{a.avgDaily}</td>
                  <td className="px-4 py-2.5 text-slate-500">{a.daysLeft === null ? "—" : `~${a.daysLeft} dias`}</td>
                  <td className="px-4 py-2.5">
                    {podeComprar ? (
                      <input aria-label={`Quantidade de ${a.name}`} inputMode="numeric" value={qtd[a.id] ?? ""} onChange={(e) => setQtd((q) => ({ ...q, [a.id]: e.target.value.replace(/\D/g, "") }))} className="w-20 rounded-lg border border-slate-200 px-2 py-1 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100" />
                    ) : (
                      <span className="font-bold text-brand-600">+{a.suggestedQty}</span>
                    )}
                    <span className="ml-1 text-[11px] text-slate-400">× {brl(a.unitCost)}</span>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">{a.supplierName || <span className="text-amber-600">sem fornecedor → solicitação</span>}</td>
                  <td className="px-4 py-2.5"><span className={`rounded-full px-2.5 py-1 text-xs font-medium ${st.cls}`}>{st.label}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
