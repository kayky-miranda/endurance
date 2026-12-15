"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ajustarPedidoAction } from "../../../compras-actions";

const num = (v: string) => Number(v.replace(",", ".")) || 0;
const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const inp = "w-24 rounded-lg border border-slate-200 px-2 py-1 text-right text-sm disabled:opacity-60 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100";

export default function PedidoClient({ id, status, editavel, itens, frete, desconto }: {
  id: string;
  status: string;
  editavel: boolean;
  itens: { id: string; name: string; quantity: number; unitCost: number }[];
  frete: number;
  desconto: number;
}) {
  const router = useRouter();
  const [linhas, setLinhas] = useState(() => itens.map((i) => ({ ...i, q: String(i.quantity), c: String(i.unitCost) })));
  const [f, setF] = useState(String(frete));
  const [d, setD] = useState(String(desconto));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const sub = linhas.reduce((t, l) => t + num(l.q) * num(l.c), 0);
  const muda = (k: number, p: Partial<{ q: string; c: string }>) => setLinhas((ls) => ls.map((l, i) => (i === k ? { ...l, ...p } : l)));

  async function salvar() {
    setBusy(true);
    const r = await ajustarPedidoAction(id, {
      itens: linhas.map((l) => ({ id: l.id, quantity: num(l.q), unitCost: num(l.c) })),
      frete: num(f),
      desconto: num(d),
    }).catch(() => ({ ok: false as const, error: "Sem resposta do servidor." }));
    setBusy(false);
    setMsg(r.ok ? { ok: true, texto: r.estado === "pendente" ? "Ajuste salvo e enviado para aprovação." : "Ajuste salvo." } : { ok: false, texto: r.error });
    if (r.ok) router.refresh();
  }

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-ink-700 dark:bg-ink-900">
      {!editavel && <p className="text-sm text-slate-500">Situação: {status}. Só pedido em rascunho ou reprovado pode ser ajustado.</p>}
      <div className="flex justify-end gap-2 text-right text-xs font-medium text-slate-400" aria-hidden>
        <span className="w-24">Quantidade</span>
        <span className="w-24">Custo (R$)</span>
      </div>
      {linhas.map((l, k) => (
        <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-700 dark:text-slate-200">
          <span className="min-w-40 flex-1">{l.name}</span>
          <input className={inp} disabled={!editavel} inputMode="numeric" aria-label={`Quantidade de ${l.name}`} value={l.q} onChange={(e) => muda(k, { q: e.target.value })} />
          <input className={inp} disabled={!editavel} inputMode="decimal" aria-label={`Custo de ${l.name}`} value={l.c} onChange={(e) => muda(k, { c: e.target.value })} />
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
        <label>Frete <input className={inp} disabled={!editavel} value={f} onChange={(e) => setF(e.target.value)} /></label>
        <label>Desconto <input className={inp} disabled={!editavel} value={d} onChange={(e) => setD(e.target.value)} /></label>
        <strong>{brl(Math.max(0, sub + num(f) - Math.min(sub, num(d))))}</strong>
      </div>
      {editavel && (
        <button type="button" onClick={salvar} disabled={busy} className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50">
          Salvar ajuste
        </button>
      )}
      {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-emerald-600" : "text-red-500"}`}>{msg.texto}</p>}
    </div>
  );
}
