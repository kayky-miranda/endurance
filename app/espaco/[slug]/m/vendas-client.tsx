"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Ban, Loader2, Printer, Receipt, CheckCircle2, AlertCircle } from "lucide-react";
import { cancelarVendaAction } from "./vendas-actions";
import type { VendaRow } from "@/lib/endurance/sale-service";

const brl = (n: number) =>
  n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Histórico de vendas do dia, com cancelamento (D64). O cancelamento pede o
 * motivo e mostra, no fim, o que o operador precisa fazer FORA do sistema
 * (devolver dinheiro, estornar cartão/PIX) — o sistema não estorna sozinho.
 */
export default function VendasClient({
  slug,
  dia,
  rows,
  resumo,
  page,
  pageCount,
  podeCancelar,
  soMinhas,
}: {
  slug: string;
  dia: string;
  rows: VendaRow[];
  resumo: { vendas: number; valor: number; canceladas: number };
  page: number;
  pageCount: number;
  podeCancelar: boolean;
  soMinhas: boolean;
}) {
  const router = useRouter();
  const [alvo, setAlvo] = useState<VendaRow | null>(null);
  const [motivo, setMotivo] = useState("");
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState("");
  const [resultado, setResultado] = useState<string[] | null>(null);

  async function confirmar() {
    if (!alvo || busy) return;
    setBusy(true);
    setErro("");
    const r = await cancelarVendaAction(alvo.id, motivo).catch(() => ({
      ok: false as const,
      error: "Sem resposta do servidor. Confira se a venda foi cancelada antes de tentar de novo.",
    }));
    setBusy(false);
    if (!r.ok) {
      setErro(r.error);
      return;
    }
    setResultado(
      r.jaCancelada ? ["Esta venda já estava cancelada."] : ["Venda cancelada.", ...r.avisos],
    );
    setAlvo(null);
    setMotivo("");
    router.refresh();
  }

  const irPara = (d: string, p = 1) =>
    router.push(`/espaco/${slug}/m/caixa?dia=${d}${p > 1 ? `&vendas=${p}` : ""}`);

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
        <div>
          <p className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
            <Receipt className="h-4 w-4 text-brand-500" />
            Histórico de vendas
            {soMinhas && (
              <span className="text-xs font-normal text-slate-400">· só as suas</span>
            )}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {resumo.vendas} {resumo.vendas === 1 ? "venda" : "vendas"} · {brl(resumo.valor)}
            {resumo.canceladas > 0 && ` · ${resumo.canceladas} cancelada(s)`}
          </p>
        </div>
        <input
          type="date"
          value={dia}
          onChange={(e) => e.target.value && irPara(e.target.value)}
          aria-label="Dia das vendas"
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-brand-500 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-200"
        />
      </div>

      {resultado && (
        <div
          role="status"
          className="mx-5 mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300"
        >
          {resultado.map((l, i) => (
            <p key={i} className={i === 0 ? "flex items-center gap-1.5 font-semibold" : "mt-1"}>
              {i === 0 && <CheckCircle2 className="h-4 w-4" />}
              {l}
            </p>
          ))}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-y border-slate-100 text-left text-xs uppercase tracking-wider text-slate-400 dark:border-ink-800">
              <th className="px-5 py-2.5 font-medium">Venda</th>
              <th className="px-5 py-2.5 font-medium">Cliente</th>
              <th className="px-5 py-2.5 font-medium">Vendedor</th>
              <th className="px-5 py-2.5 font-medium">Pagamento</th>
              <th className="px-5 py-2.5 text-right font-medium">Total</th>
              <th className="px-5 py-2.5 text-right font-medium">Ações</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-5 py-8 text-center text-slate-400">
                  Nenhuma venda neste dia.
                </td>
              </tr>
            )}
            {rows.map((v) => (
              <tr
                key={v.id}
                data-venda={v.codigo}
                className={`border-b border-slate-100 last:border-0 dark:border-ink-800 ${v.cancelada ? "bg-slate-50 dark:bg-ink-950/40" : ""}`}
              >
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                  <span className="block font-medium text-slate-700 dark:text-slate-200">
                    {v.codigo}
                  </span>
                  {v.quando}
                  {v.nota && <span className="block text-[11px]">{v.nota}</span>}
                </td>
                <td className="px-5 py-3 text-slate-600 dark:text-slate-300">{v.cliente}</td>
                <td className="px-5 py-3 text-slate-600 dark:text-slate-300">{v.vendedor}</td>
                <td className="px-5 py-3 text-xs text-slate-500 dark:text-slate-400">
                  {v.pagamentos}
                  {v.desconto > 0 && (
                    <span className="block">desconto {brl(v.desconto)}</span>
                  )}
                </td>
                <td
                  className={`px-5 py-3 text-right font-medium ${v.cancelada ? "text-slate-400 line-through" : "text-slate-700 dark:text-slate-200"}`}
                >
                  {brl(v.total)}
                  {v.cancelada && (
                    <span
                      className="mt-0.5 block text-[11px] font-semibold uppercase text-red-500 no-underline"
                      title={`${v.motivoCancelamento} — ${v.canceladaPor}`}
                    >
                      cancelada
                    </span>
                  )}
                </td>
                <td className="px-5 py-3">
                  <div className="flex items-center justify-end gap-2">
                    <Link
                      href={`/espaco/${slug}/recibo/${v.id}`}
                      target="_blank"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 transition hover:border-brand-500 hover:text-brand-500 dark:border-ink-600 dark:text-slate-300"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      Recibo
                    </Link>
                    {podeCancelar && !v.cancelada && (
                      <button
                        type="button"
                        onClick={() => {
                          setAlvo(v);
                          setErro("");
                          setResultado(null);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs text-red-500 transition hover:bg-red-500/10 dark:border-red-500/30"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        Cancelar venda
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pageCount > 1 && (
        <div className="flex items-center justify-between px-5 py-3 text-xs text-slate-500">
          <span>
            Página {page} de {pageCount}
          </span>
          <div className="flex gap-2">
            <button disabled={page <= 1} onClick={() => irPara(dia, page - 1)} className="rounded-lg border px-2.5 py-1 disabled:opacity-40">
              Anterior
            </button>
            <button disabled={page >= pageCount} onClick={() => irPara(dia, page + 1)} className="rounded-lg border px-2.5 py-1 disabled:opacity-40">
              Próxima
            </button>
          </div>
        </div>
      )}

      {alvo && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancelar-titulo"
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl dark:bg-ink-900">
            <h2 id="cancelar-titulo" className="text-base font-semibold text-slate-800 dark:text-slate-100">
              Cancelar a venda {alvo.codigo} — {brl(alvo.total)}?
            </h2>
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-slate-500 dark:text-slate-400">
              <li>Os produtos voltam ao estoque.</li>
              <li>Os recebíveis da venda são cancelados.</li>
              <li>A nota fiscal é cancelada na SEFAZ (só dentro do prazo).</li>
              <li>Cartão e PIX: o estorno é feito por você na maquininha ou no banco.</li>
            </ul>
            <label htmlFor="motivo-cancelamento" className="mt-4 block text-xs font-medium text-slate-600 dark:text-slate-300">
              Motivo (mínimo 15 caracteres)
            </label>
            <textarea
              id="motivo-cancelamento"
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              rows={2}
              maxLength={255}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 outline-none focus:border-brand-500 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100"
            />
            {erro && (
              <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm text-red-500">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                {erro}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAlvo(null)}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 dark:border-ink-600 dark:text-slate-300"
              >
                Voltar
              </button>
              <button
                type="button"
                onClick={confirmar}
                disabled={busy || motivo.trim().length < 15}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-500 px-3 py-2 text-sm font-semibold text-white transition hover:bg-red-600 disabled:opacity-50"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Confirmar cancelamento
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
