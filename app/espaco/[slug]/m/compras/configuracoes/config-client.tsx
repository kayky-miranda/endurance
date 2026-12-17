"use client";

import { useState } from "react";
import { Loader2, Save } from "lucide-react";
import type { PoliticaInput } from "@/lib/endurance/order-approval";
import { salvarAprovadorAction, salvarPoliticaAction } from "../../compras-actions";

const box = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-ink-700 dark:bg-ink-900";
const inp = "w-28 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100";

export default function ConfigClient({
  inicial,
  aprovadores,
  centros,
  categorias,
}: {
  inicial: PoliticaInput;
  aprovadores: { userId: string; name: string; email: string; aprovador: boolean; limite: number }[];
  centros: { id: string; name: string }[];
  categorias: string[];
}) {
  const [p, setP] = useState(inicial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [lista, setLista] = useState(aprovadores);
  const set = <K extends keyof PoliticaInput>(k: K, v: PoliticaInput[K]) => setP((x) => ({ ...x, [k]: v }));

  const alterna = (k: "centrosObrigatorios" | "categoriasObrigatorias", v: string) => {
    const l = p[k] ?? [];
    set(k, l.includes(v) ? l.filter((x) => x !== v) : [...l, v]);
  };
  const grupos = [
    { k: "centrosObrigatorios" as const, titulo: "Centros de custo que sempre exigem aprovação", ops: centros.map((c) => ({ v: c.id, nome: c.name })) },
    { k: "categoriasObrigatorias" as const, titulo: "Categorias de produto que sempre exigem aprovação", ops: categorias.map((c) => ({ v: c, nome: c })) },
  ].filter((g) => g.ops.length > 0);

  async function salvar() {
    setBusy(true);
    setMsg("");
    const r = await salvarPoliticaAction(p);
    setBusy(false);
    setMsg(r.ok ? "Regras salvas." : (r.error ?? "Falha ao salvar."));
  }
  async function aprovador(userId: string, ativo: boolean, limite: number) {
    const r = await salvarAprovadorAction(userId, ativo, limite);
    if (!r.ok) return setMsg(r.error ?? "Falha.");
    setLista((l) => l.map((u) => (u.userId === userId ? { ...u, aprovador: ativo, limite } : u)));
  }

  return (
    <div className="space-y-5">
      <section className={box}>
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Aprovação de pedidos</h2>
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={p.exigeAprovacao} onChange={(e) => set("exigeAprovacao", e.target.checked)} />
          Pedido de compra precisa de aprovação antes de ir ao fornecedor
        </label>
        {p.exigeAprovacao && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-sm text-slate-600 dark:text-slate-300">
              Aprovar sozinho pedidos até (R$, 0 = nenhum)
              <input className={`${inp} mt-1 block`} inputMode="decimal" value={String(p.autoAprovarAte)} onChange={(e) => set("autoAprovarAte", Number(e.target.value.replace(",", ".")) || 0)} />
            </label>
            <label className="text-sm text-slate-600 dark:text-slate-300">
              Aprovações necessárias (pessoas diferentes)
              <input className={`${inp} mt-1 block`} type="number" min={1} max={5} value={p.aprovacoesNecessarias} onChange={(e) => set("aprovacoesNecessarias", Number(e.target.value) || 1)} />
            </label>
            {grupos.map((g) => (
              <fieldset key={g.k} className="text-sm text-slate-600 dark:text-slate-300">
                <legend>{g.titulo}</legend>
                <div className="mt-1 flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
                  {g.ops.map((o) => (
                    <label key={o.v} className="flex items-center gap-1.5">
                      <input type="checkbox" checked={(p[g.k] ?? []).includes(o.v)} onChange={() => alterna(g.k, o.v)} /> {o.nome}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        )}
      </section>

      <section className={box}>
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Conferência de notas</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-sm text-slate-600 dark:text-slate-300">
            Tolerância de quantidade (%)
            <input className={`${inp} mt-1 block`} inputMode="decimal" value={String(p.toleranciaQtdPct)} onChange={(e) => set("toleranciaQtdPct", Number(e.target.value.replace(",", ".")) || 0)} />
          </label>
          <label className="text-sm text-slate-600 dark:text-slate-300">
            Tolerância de valor (%)
            <input className={`${inp} mt-1 block`} inputMode="decimal" value={String(p.toleranciaValorPct)} onChange={(e) => set("toleranciaValorPct", Number(e.target.value.replace(",", ".")) || 0)} />
          </label>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={p.bloquearDivergenciaQtd} onChange={(e) => set("bloquearDivergenciaQtd", e.target.checked)} />
          Divergência de quantidade impede concluir
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={p.bloquearDivergenciaValor} onChange={(e) => set("bloquearDivergenciaValor", e.target.checked)} />
          Divergência de valor impede concluir (desligado: conclui, mas o título nasce com pagamento bloqueado)
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={p.cienciaAutomatica} onChange={(e) => set("cienciaAutomatica", e.target.checked)} />
          Dar ciência da emissão automaticamente ao capturar notas (libera o XML; não confirma a operação)
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={Boolean(p.entradaAntecipada)} onChange={(e) => set("entradaAntecipada", e.target.checked)} />
          Entrada antecipada: o recebimento põe a mercadoria no estoque BLOQUEADO (conta no saldo, não vende) até concluir a conferência
        </label>
      </section>

      <div className="flex items-center gap-3">
        <button type="button" onClick={salvar} disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Salvar regras
        </button>
        {msg && <span role="status" className="text-sm text-slate-600 dark:text-slate-300">{msg}</span>}
      </div>

      <section className={box}>
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Aprovadores</h2>
        <p className="mt-1 text-xs text-slate-500">Sem nenhum aprovador marcado, o administrador aprova. Limite 0 = sem limite.</p>
        <ul className="mt-3 divide-y divide-slate-100 dark:divide-ink-800">
          {lista.map((u) => (
            <li key={u.userId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span className="text-slate-700 dark:text-slate-200">{u.name} <span className="text-xs text-slate-400">{u.email}</span></span>
              <span className="flex items-center gap-2">
                <label className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                  <input type="checkbox" checked={u.aprovador} onChange={(e) => aprovador(u.userId, e.target.checked, u.limite)} /> aprova
                </label>
                {u.aprovador && (
                  <input aria-label={`Limite de ${u.name}`} className={inp} inputMode="decimal" defaultValue={String(u.limite)} onBlur={(e) => aprovador(u.userId, true, Number(e.target.value.replace(",", ".")) || 0)} />
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
