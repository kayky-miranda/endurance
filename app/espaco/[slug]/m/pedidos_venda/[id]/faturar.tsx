"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, Loader2, Plus, ReceiptText, Trash2 } from "lucide-react";
import { cents, type Parcela } from "@/lib/endurance/quote-rules";
import { cancelarPedidoAction, faturarPedidoAction } from "../../comercial-actions";
import { brl, btn, btnPri, card, inputCls, labelCls } from "../../comercial-ui";

const num = (v: string) => Number(v.includes(",") ? v.replace(/\./g, "").replace(",", ".") : v) || 0;
const dec = (n: number) => n.toFixed(2).replace(".", ",");

/** Faturar: parte recebida no ato e parte a prazo. Tem de fechar o total. */
export default function Faturar({ slug, id, total, parcelas, hoje, podeFaturar }: {
  slug: string;
  id: string;
  total: number;
  parcelas: Parcela[];
  hoje: string;
  podeFaturar: boolean;
}) {
  const router = useRouter();
  // "À vista" combinado vira recebimento no ato; o resto já vem em parcelas.
  const aVista = parcelas.length === 1 && parcelas[0].venc === hoje;
  const [metodo, setMetodo] = useState<"dinheiro" | "credito" | "debito">("dinheiro");
  const [agora, setAgora] = useState(aVista ? dec(total) : "");
  const [ps, setPs] = useState(() => (aVista ? [] : parcelas.map((p) => ({ venc: p.venc, v: dec(p.valor) }))));
  const [busy, setBusy] = useState("");
  const [erro, setErro] = useState<{ texto: string; caixa?: boolean } | null>(null);
  const falta = cents(total) - cents(num(agora)) - ps.reduce((s, p) => s + cents(num(p.v)), 0);

  async function faturar() {
    setErro(null);
    setBusy("fat");
    const r = await faturarPedidoAction(id, {
      agora: cents(num(agora)) > 0 ? { method: metodo, amount: num(agora) } : null,
      parcelas: ps.map((p) => ({ venc: p.venc, valor: num(p.v) })),
    }).catch(() => ({ ok: false as const, error: "Sem resposta do servidor. Recarregue: faturar de novo não duplica a venda." }));
    setBusy("");
    if (!r.ok) return setErro({ texto: r.error, caixa: "code" in r && r.code === "CAIXA_FECHADO" });
    if (r.avisos.length) window.alert(r.avisos.join("\n"));
    router.refresh();
  }
  async function cancelar() {
    const m = window.prompt("Motivo do cancelamento:");
    if (m === null) return;
    setBusy("canc");
    setErro(null);
    const r = await cancelarPedidoAction(id, m).catch(() => ({ ok: false as const, error: "Sem resposta do servidor." }));
    setBusy("");
    if (!r.ok) return setErro({ texto: r.error });
    router.refresh();
  }

  return (
    <section className={`${card} space-y-3 p-5`} aria-label="Faturar pedido">
      <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Faturar</h2>
      {!podeFaturar ? (
        <p className="text-sm text-slate-500">Faturar exige a permissão de realizar vendas. Peça a quem opera o caixa.</p>
      ) : (
        <>
          <p className="text-xs text-slate-500">Registra a venda: baixa o estoque, lança no financeiro e usa o seu caixa aberto.</p>
          <div className="flex gap-2">
            <label className={`${labelCls} flex-1`}>Recebido agora (R$)
              <input inputMode="decimal" aria-label="Recebido agora" className={`${inputCls} text-right`} value={agora} onChange={(e) => setAgora(e.target.value)} />
            </label>
            <label className={`${labelCls} flex-1`}>Forma
              <select aria-label="Forma de pagamento" className={inputCls} value={metodo} onChange={(e) => setMetodo(e.target.value as typeof metodo)}>
                <option value="dinheiro">Dinheiro</option>
                <option value="debito">Débito</option>
                <option value="credito">Crédito</option>
              </select>
            </label>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className={labelCls}>A prazo (contas a receber)</span>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-medium text-brand-600"
                onClick={() => setPs((l) => [...l, { venc: hoje, v: falta > 0 ? dec(falta / 100) : "" }])}
              >
                <Plus className="h-3.5 w-3.5" /> Parcela
              </button>
            </div>
            {ps.map((p, k) => (
              <div key={k} className="flex items-center gap-2">
                <input type="date" min={hoje} aria-label={`Vencimento da parcela ${k + 1}`} className={inputCls} value={p.venc} onChange={(e) => setPs((l) => l.map((x, i) => (i === k ? { ...x, venc: e.target.value } : x)))} />
                <input inputMode="decimal" aria-label={`Valor da parcela ${k + 1}`} className={`${inputCls} text-right`} value={p.v} onChange={(e) => setPs((l) => l.map((x, i) => (i === k ? { ...x, v: e.target.value } : x)))} />
                <button type="button" className="text-slate-400 hover:text-red-500" onClick={() => setPs((l) => l.filter((_, i) => i !== k))}>
                  <Trash2 className="h-4 w-4" /><span className="sr-only">Remover parcela {k + 1}</span>
                </button>
              </div>
            ))}
          </div>
          <p className={`text-sm ${falta === 0 ? "text-emerald-600" : "text-amber-600"}`} role="status">
            {falta === 0 ? "Pagamento fecha com o total." : falta > 0 ? `Faltam ${brl(falta / 100)}.` : `Passou ${brl(-falta / 100)} do total.`}
          </p>
          <p className="text-xs text-slate-400">Pix: lance como parcela com vencimento hoje e dê baixa no Financeiro quando cair.</p>
        </>
      )}
      {erro && (
        <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-400">
          {erro.texto} {erro.caixa && <Link className="font-medium underline" href={`/espaco/${slug}/m/caixa`}>Abrir caixa</Link>}
        </p>
      )}
      <div className="flex gap-2">
        {podeFaturar && (
          <button type="button" className={`${btnPri} flex-1`} disabled={Boolean(busy) || falta !== 0} onClick={faturar}>
            {busy === "fat" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />} Faturar pedido
          </button>
        )}
        <button type="button" className={btn} disabled={Boolean(busy)} onClick={cancelar}>
          {busy === "canc" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />} Cancelar
        </button>
      </div>
    </section>
  );
}
