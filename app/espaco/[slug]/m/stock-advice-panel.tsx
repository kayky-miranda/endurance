"use client";

import { useEffect, useState } from "react";
import { Sparkles, Loader2 } from "lucide-react";
import { stockAdviceAction } from "./reports-actions";

/**
 * Recomendação de reposição. Ao abrir a tela sai a análise AUTOMÁTICA
 * (heurística, sem IA e sem crédito); a leitura da IA só quando o usuário
 * pede. Antes, cada visita ao Estoque gastava 1 crédito de IA do cliente e
 * esperava o modelo responder.
 */
export default function StockAdvicePanel() {
  const [text, setText] = useState("");
  const [source, setSource] = useState<"ai" | "heuristic" | null>(null);
  const [loading, setLoading] = useState(true);

  async function load(ia = false) {
    setLoading(true);
    const res = await stockAdviceAction({ ia });
    if (res.ok) {
      setText(res.text);
      setSource(res.source);
    }
    setLoading(false);
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="rounded-2xl border border-brand-500/30 bg-brand-500/5 p-4">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold text-brand-600 dark:text-brand-300">
          <Sparkles className="h-4 w-4" />
          Recomendação de reposição
          {source && (
            <span className="rounded-full bg-white/60 px-2 py-0.5 text-[10px] font-normal text-slate-500 dark:bg-ink-900/60">
              {source === "ai" ? "Gemini" : "automático"}
            </span>
          )}
        </p>
        <button
          onClick={() => load(true)}
          disabled={loading}
          title="Gera a análise com IA — usa 1 crédito de IA"
          className="inline-flex items-center gap-1 rounded-lg border border-brand-500/40 px-2.5 py-1 text-xs font-medium text-brand-600 transition hover:bg-brand-500/10 disabled:opacity-40 dark:text-brand-300"
        >
          <Sparkles className="h-3.5 w-3.5" /> Analisar com IA · 1 crédito
        </button>
      </div>
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" /> Analisando o estoque…
        </p>
      ) : (
        <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          {text}
        </p>
      )}
    </div>
  );
}
